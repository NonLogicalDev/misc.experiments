"""Serve a USD hierarchy or one composed prim from a declared local artifact."""

from pathlib import Path

from pxr import Ar, Sdf, Tf, Usd, UsdUtils


def prim_path(text: str, attribute: str | None):
    if not text or not Sdf.Path.IsValidPathString(text):
        raise ValueError("Invalid USD path")
    path = Sdf.Path(text)
    if not path.IsAbsolutePath() or not path.IsPrimPath() or path.ContainsPrimVariantSelection():
        raise ValueError("Expected an absolute prim path")
    if attribute is not None and not Sdf.Path.IsValidNamespacedIdentifier(attribute):
        raise ValueError("Invalid USD attribute name")
    return path


def list_children(path: Path, parent: str):
    """Describe one level without materializing attributes or loading sibling payloads."""
    target = Sdf.Path.absoluteRootPath if parent == "/" else prim_path(parent, None)
    try:
        stage = Usd.Stage.OpenMasked(str(path.resolve(strict=True)),
                                     Usd.StagePopulationMask([target]), load=Usd.Stage.LoadNone)
        node = stage.GetPseudoRoot()
        for prefix in target.GetPrefixes():
            node = stage.GetPrimAtPath(prefix)
            if not node or not node.IsActive() or node.IsAbstract():
                raise KeyError(parent)
            if node.HasPayload() and not node.IsLoaded():
                stage.Load(prefix, Usd.LoadWithoutDescendants)
                if node.GetPrimIndex().localErrors:
                    raise OSError("Could not compose USD payload")
        # Usd.PrimDefaultPredicate excludes unloaded payloads. They must remain
        # discoverable even when all their descendants live in another file.
        visible = Usd.TraverseInstanceProxies(Usd.PrimIsActive & Usd.PrimIsDefined & ~Usd.PrimIsAbstract)
        return [
            dict(path=str(child.GetPath()), type_name=child.GetTypeName(),
                 has_children=bool(child.GetFilteredChildren(visible)), has_payload=child.HasPayload())
            for child in node.GetFilteredChildren(visible)
        ]
    except Tf.ErrorException as error:
        raise OSError("Could not inspect USD stage") from error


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


def layer(path: Path, name: str, prim: str | None = None, attribute: str | None = None) -> bytes:
    """Return a hierarchy, one composed prim or one attribute as USDA."""
    selected = prim_path(prim, attribute) if prim is not None else None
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
