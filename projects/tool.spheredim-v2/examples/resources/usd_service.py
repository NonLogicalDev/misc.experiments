"""Serve a USD hierarchy or one composed prim from a declared local artifact."""

from pathlib import Path

from pxr import Ar, Sdf, Tf, Usd, UsdUtils


def selection(operation, query):
    if operation == "stage.usda" and not query:
        return None, None
    if (operation != "prim.usda" or "path" not in query or query.keys() - {"path", "attribute"}
            or any(len(values) != 1 or not values[0] for values in query.values())):
        raise ValueError("Expected one prim path and at most one attribute")
    text = query["path"][0]
    if not Sdf.Path.IsValidPathString(text):
        raise ValueError("Invalid USD path")
    path = Sdf.Path(text)
    if not path.IsAbsolutePath() or not path.IsPrimPath() or path.ContainsPrimVariantSelection():
        raise ValueError("Expected an absolute prim path")
    attribute = query["attribute"][0] if "attribute" in query else None
    if attribute and not Sdf.Path.IsValidNamespacedIdentifier(attribute):
        raise ValueError("Invalid USD attribute name")
    return path, attribute


def copy_prim(source, output, selected, attribute, asset):
    path = source.GetPath()
    dest = output.DefinePrim(path, source.GetTypeName())
    for key in ("apiSchemas", "kind"):
        if source.HasAuthoredMetadata(key):
            dest.SetMetadata(key, source.GetMetadata(key))

    if path == selected and attribute:
        prop = source.GetAttribute(attribute)
        if not prop or not prop.IsAuthored():
            raise KeyError(attribute)
        prop.FlattenTo(dest)
        return

    payload = False
    for prop in source.GetAuthoredProperties():
        key = prop.GetName()
        transform = key.startswith("xformOp:") or key in ("xformOpOrder", "visibility", "purpose")
        if selected and path != selected and not transform:
            continue
        # Check the declared type before touching any geometry array.
        if (not selected and isinstance(prop, Usd.Attribute) and prop.GetTypeName().isArray
                and not transform and key not in ("extent", "extentsHint")):
            payload = True
            continue
        prop.FlattenTo(dest)
    # A mesh payload already composes its face subsets and their indices.
    if payload and not dest.GetParent().HasAuthoredPayloads():
        dest.GetPayloads().AddPayload(asset, path)


def layer(path: Path, operation: str, query: dict[str, list[str]], name: str | None = None) -> bytes:
    """Return USDA bytes. Only the manifest determines the local file and public name."""
    selected, attribute = selection(operation, query)
    name = path.name if name is None else name
    path = path.resolve(strict=True)
    if not name or name in (".", "..") or any(c in name for c in "/\\[]@?#\0\r\n"):
        raise ValueError("Expected a public filename")
    asset = "../" + name
    try:
        if selected:
            source = Usd.Stage.OpenMasked(str(path), Usd.StagePopulationMask([selected]))
            if not source.GetPrimAtPath(selected):
                raise KeyError(str(selected))
            prims = (source.GetPrimAtPath(p) for p in selected.GetPrefixes())
        else:
            source = Usd.Stage.Open(str(path))
            prims = source.Traverse()

        output = Usd.Stage.CreateInMemory("view.usda", load=Usd.Stage.LoadNone)
        for key in ("metersPerUnit", "upAxis", "startTimeCode", "endTimeCode",
                    "framesPerSecond", "timeCodesPerSecond"):
            if source.HasAuthoredMetadata(key):
                output.SetMetadata(key, source.GetMetadata(key))
        for prim in prims:
            copy_prim(prim, output, selected, attribute, asset)
        default = source.GetDefaultPrim()
        if default and (target := output.GetPrimAtPath(default.GetPath())):
            output.SetDefaultPrim(target)

        # FlattenTo resolves textures to absolute paths. Only the declared
        # package and its members are available at this public URL.
        def public_path(value):
            if value == asset:
                return value
            outer, member = Ar.SplitPackageRelativePathOuter(value)
            if outer != str(path):
                return ""
            return Ar.JoinPackageRelativePath(asset, member) if member else asset

        result = output.GetRootLayer()
        UsdUtils.ModifyAssetPaths(result, public_path)
        return result.ExportToString().encode()
    except Tf.ErrorException as error:
        raise ValueError("Could not compose USD artifact") from error
