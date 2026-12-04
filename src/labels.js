// Strip the hidden disambiguation suffix (e.g. 'Flavor|food' -> 'Flavor')
export const stripLabelSuffix = (label) => {
  const pipeIdx = label.indexOf('|')
  return pipeIdx === -1 ? label : label.slice(0, pipeIdx)
}

// Renames a node, keeping the summary of its old label and marking it custom.
// A built-in node renamed is excluded from its parent's built-in children, as
// deleting it would, so it is not stored again beside the renamed one.
export const renameNode = (nodes, nodeId, newLabel, builtInSummary) => {
  const node = nodes.find((n) => n.id === nodeId)
  const excludeFrom = node && !node.isCustom && node.label !== newLabel ? node.parentId : null
  return nodes.map((n) => {
    if (n.id === nodeId) return { ...n, label: newLabel, summary: n.summary || builtInSummary(n.label) || undefined, isCustom: true }
    if (excludeFrom != null && n.id === excludeFrom && !(n.excludedChildLabels || []).includes(node.label)) {
      return { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), node.label] }
    }
    return n
  })
}

// Splits text into plain-text and link parts, so web links in a summary can be
// rendered clickable: full http(s) URLs, www. addresses and bare lowercase
// domains such as body-atlas-hd.vercel.app. Trailing sentence punctuation is
// left out of the link. Each link part is { text, href }.
const LINK_PATTERN = /\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|app|dev|edu|gov|co|ai)\b(?:\/[^\s<>"]*)?/g
export const splitLinks = (text) => {
  if (!text) return []
  const parts = []
  let last = 0
  for (const match of text.matchAll(LINK_PATTERN)) {
    let link = match[0]
    let start = match.index
    if (start > 0 && /[@\w.-]/.test(text[start - 1]) && !/^https?:/.test(link)) continue
    link = link.replace(/[.,;:!?'"]+$/, '')
    if (link.endsWith(')') && !link.includes('(')) link = link.slice(0, -1)
    if (!link) continue
    if (start > last) parts.push(text.slice(last, start))
    parts.push({ text: link, href: /^https?:/.test(link) ? link : `https://${link}` })
    last = start + link.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}
