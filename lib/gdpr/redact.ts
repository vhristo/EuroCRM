const REPLACEMENT = '[redacted]'

/**
 * Returns a function that removes the given names, addresses and numbers from
 * free text. Only whole words match, so "Ann" leaves "Annual" alone.
 */
export function createRedactor(terms: Array<string | undefined>): (text: string) => string {
  const patterns = [...new Set(terms.map((term) => term?.trim() ?? ''))]
    // Single letters are initials or placeholders and would shred the text
    .filter((term) => term.length > 1)
    // Longest first, so a full name becomes one replacement
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))

  if (patterns.length === 0) return (text) => text

  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${patterns.join('|')})(?![\\p{L}\\p{N}])`,
    'giu'
  )
  return (text) => text.replace(pattern, REPLACEMENT)
}
