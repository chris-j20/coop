export function folderTree(folders = []) {
  const groups = new Map()
  for (const folder of folders) {
    const siblings = groups.get(folder.parentId ?? null) ?? []
    siblings.push(folder)
    groups.set(folder.parentId ?? null, siblings)
  }
  const branch = (parentId) => (groups.get(parentId) ?? []).map((folder) => ({ ...folder, children: branch(folder.id) }))
  return branch(null)
}

export function folderPaths(folders) {
  const flat = (nodes, prefix = "", depth = 0) => nodes.flatMap(({ children, ...folder }) => {
    const path = prefix ? `${prefix} / ${folder.name}` : folder.name
    return [{ ...folder, depth, path }, ...flat(children, path, depth + 1)]
  })
  return flat(folderTree(folders))
}
