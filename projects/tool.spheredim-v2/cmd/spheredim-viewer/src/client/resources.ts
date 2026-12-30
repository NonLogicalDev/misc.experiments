// A scene can refer to a project artifact or a named pipeline resource.
// The colon cannot occur in an artifact ID. Keep this distinction local to
// scene bindings. Graph references still use their own artifact IDs.
export const resourcePrefix = "resource:";

export function validateResourceURI(uri: string) {
  if (!uri.startsWith(resourcePrefix)) throw Error("Expected a resource: URI");
  resourceParts(uri.slice(resourcePrefix.length));
}

export function resourceParts(path: string) {
  const [provider, ...parts] = path.split("/");
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$/.test(provider) ||
      !parts.length || parts.some((part) => !part || part === "." ||
        part === ".." || /[\\%?#\x00-\x1f]/.test(part)))
    throw Error("Expected a provider name and a relative resource path");
  return [provider, ...parts];
}
