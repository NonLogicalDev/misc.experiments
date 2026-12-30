"""Open layers served by the installed addon with an independent OpenUSD client."""

import tempfile
import unittest
from pathlib import Path

from pxr import Sdf, Usd, UsdGeom, UsdShade, UsdUtils

from service_client import ServiceProcess


class USDService(ServiceProcess, unittest.TestCase):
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

        self.start_service(self.root, {
            "source.usdc": {"file": "source.usdc"},
            "model.usdz": {"file": "private.usdz"},
        })

    def test_load_one_mesh(self):
        data = self.get_stage("source.usdc")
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
            file = self.views / f"{attribute}.usda"
            file.write_bytes(self.get_prim("source.usdc", self.mesh, attribute))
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
        for data in (self.get_stage("model.usdz"), self.get_prim("model.usdz", "/World/Glass")):
            self.assertNotIn(bytes(self.root), data)
            self.assertNotIn(b"private.usdz", data)
            view = Sdf.Layer.CreateAnonymous()
            self.assertTrue(view.ImportFromString(data.decode()))
            texture = view.GetAttributeAtPath("/World/Glass.inputs:map").default
            self.assertEqual(texture.path, "../model.usdz[glass.png]")

    def test_invalid_selections(self):
        for path in ("", "relative", "/", "/A.points"):
            with self.subTest(path=path):
                self.get_prim("source.usdc", path, status=400)
        for attribute in ("", "../file"):
            with self.subTest(attribute=attribute):
                self.get_prim("source.usdc", self.mesh, attribute, status=400)
        self.get_prim("source.usdc", "/Unknown", status=404)
        self.get_prim("source.usdc", self.mesh, "unknown", status=404)

    def test_children(self):
        top = self.list_children("source.usdc", "/")
        self.assertEqual([(c.path, c.type_name, c.has_children) for c in top],
                         [("/World", "Xform", True)])
        children = self.list_children("source.usdc", "/World/Hall")
        self.assertEqual([(c.path, c.type_name, c.has_children) for c in children],
                         [(self.mesh, "Mesh", True), (self.other, "Mesh", False)])
        self.assertFalse(any(c.has_payload for c in children))
        self.assertEqual(list(self.list_children("source.usdc", self.other)), [])
        for path in ("", "relative", "/World.points", "/World{view=front}"):
            with self.subTest(path=path):
                self.list_children("source.usdc", path, status=400)
        self.list_children("source.usdc", "/World/Unknown", status=404)
        self.list_children("unpublished.usdc", "/", status=404)
