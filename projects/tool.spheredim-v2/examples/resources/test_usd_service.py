"""Native OpenUSD integration tests. Skip these when the optional bindings are absent."""

import tempfile
import unittest
from pathlib import Path

try:
    from pxr import Sdf, Usd, UsdGeom, UsdShade, UsdUtils
except ModuleNotFoundError as error:
    if error.name != "pxr":
        raise
    raise unittest.SkipTest("Requires OpenUSD Python bindings") from error

from usd_service import layer


class USDService(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.views = self.root / "views"
        self.views.mkdir()
        self.file = self.root / "source.usdc"
        stage = Usd.Stage.CreateNew(str(self.file))
        UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.z)
        UsdGeom.SetStageMetersPerUnit(stage, 0.01)
        world = UsdGeom.Xform.Define(stage, "/World")
        stage.SetDefaultPrim(world.GetPrim())
        world.AddTranslateOp().Set((10, 20, 30))
        hall = UsdGeom.Xform.Define(stage, "/World/Hall")
        hall.AddRotateZOp().Set(35)
        hall.CreateVisibilityAttr("invisible")
        material = UsdShade.Material.Define(stage, "/World/Glass")
        (self.root / "glass.png").write_bytes(b"texture")
        material.CreateInput("map", Sdf.ValueTypeNames.Asset).Set(Sdf.AssetPath("./glass.png"))
        self.mesh = "/World/Hall/Window"
        self.other = "/World/Hall/Chair"
        for path in (self.mesh, self.other):
            mesh = UsdGeom.Mesh.Define(stage, path)
            mesh.CreatePointsAttr([(0, 0, 0), (1, 0, 0), (1, 2, 0)])
            mesh.CreateExtentAttr([(0, 0, 0), (1, 2, 0)])
            mesh.CreateFaceVertexCountsAttr([3])
            mesh.CreateFaceVertexIndicesAttr([0, 1, 2])
            UsdShade.MaterialBindingAPI.Apply(mesh.GetPrim()).Bind(material)
        subset = UsdGeom.Subset.Define(stage, self.mesh + "/Pane")
        subset.CreateElementTypeAttr("face")
        subset.CreateIndicesAttr([0])
        stage.GetRootLayer().Save()
        self.source = stage

    def test_load_one_mesh(self):
        data = layer(self.file, "stage.usda", {})
        self.assertIn(b"@../source.usdc@</World/Hall/Window>", data)
        self.assertNotIn(bytes(self.root), data)
        index = self.views / "stage.usda"
        index.write_bytes(data)
        view = Usd.Stage.Open(str(index), load=Usd.Stage.LoadNone)
        self.assertEqual(view.GetDefaultPrim().GetPath(), "/World")
        self.assertEqual(UsdGeom.GetStageUpAxis(view), "Z")
        self.assertEqual(UsdGeom.GetStageMetersPerUnit(view), 0.01)
        self.assertEqual([(p.GetPath(), p.GetTypeName()) for p in self.source.Traverse()],
                         [(p.GetPath(), p.GetTypeName()) for p in view.TraverseAll()])
        original = self.source.GetPrimAtPath(self.mesh)
        mesh = view.GetPrimAtPath(self.mesh)
        self.assertFalse(mesh.IsLoaded())
        self.assertIsNone(mesh.GetAttribute("points").Get())
        self.assertEqual(mesh.GetAttribute("extent").Get(), original.GetAttribute("extent").Get())
        self.assertEqual(UsdGeom.Imageable(mesh).ComputeVisibility(), "invisible")
        material = UsdShade.MaterialBindingAPI(mesh).ComputeBoundMaterial()[0]
        self.assertEqual(material.GetPath(), "/World/Glass")
        view.Load(self.mesh)
        self.assertTrue(mesh.IsLoaded())
        for name in ("points", "faceVertexCounts", "faceVertexIndices"):
            self.assertEqual(mesh.GetAttribute(name).Get(), original.GetAttribute(name).Get())
        self.assertEqual(list(mesh.GetChild("Pane").GetAttribute("indices").Get()), [0])
        self.assertFalse(view.GetPrimAtPath(self.other).IsLoaded())

    def test_select_prim_and_attribute(self):
        for attribute in (None, "points"):
            query = {"path": [self.mesh]}
            if attribute:
                query["attribute"] = [attribute]
            file = self.views / f"{attribute}.usda"
            file.write_bytes(layer(self.file, "prim.usda", query))
            result = Usd.Stage.Open(str(file))
            original = self.source.GetPrimAtPath(self.mesh)
            mesh = result.GetPrimAtPath(self.mesh)
            self.assertEqual([p.GetPath() for p in result.Traverse()], mesh.GetPath().GetPrefixes())
            self.assertEqual(UsdGeom.XformCache().GetLocalToWorldTransform(mesh),
                             UsdGeom.XformCache().GetLocalToWorldTransform(original))
            self.assertEqual(mesh.GetAttribute("points").Get(), original.GetAttribute("points").Get())
            names = [p.GetName() for p in mesh.GetAuthoredProperties()]
            self.assertEqual(names, ["points"] if attribute else
                             [p.GetName() for p in original.GetAuthoredProperties()])

    def test_public_package_name(self):
        package = self.root / "private.usdz"
        self.assertTrue(UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(str(self.file)), str(package)))
        for op, query in [("stage.usda", {}), ("prim.usda", {"path": ["/World/Glass"]})]:
            data = layer(package, op, query, name="model.usdz")
            self.assertNotIn(bytes(self.root), data)
            self.assertNotIn(b"private.usdz", data)
            self.assertIn(b"@../model.usdz[glass.png]@", data)

    def test_queries(self):
        for query in ({}, {"path": []}, {"path": ["relative"]}, {"path": ["/"]},
                      {"path": ["/A", "/B"]}, {"path": ["/A.points"]},
                      {"path": [self.mesh], "attribute": ["../file"]},
                      {"path": [self.mesh], "file": ["other.usda"]}):
            with self.assertRaises(ValueError):
                layer(self.file, "prim.usda", query)
        with self.assertRaises(ValueError):
            layer(self.file, "stage.usda", {"path": [self.mesh]})
        with self.assertRaises(ValueError):
            layer(self.file, "stage.usda", {}, name="../file.usda")
        with self.assertRaises(KeyError):
            layer(self.file, "prim.usda", {"path": ["/Unknown"]})
        with self.assertRaises(KeyError):
            layer(self.file, "prim.usda", {"path": [self.mesh], "attribute": ["unknown"]})


if __name__ == "__main__":
    unittest.main()
