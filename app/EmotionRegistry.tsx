'use client'

import { useState } from 'react'
import { useServerInsertedHTML } from 'next/navigation'
import createCache from '@emotion/cache'
import { CacheProvider } from '@emotion/react'

/**
 * Collects MUI's styles while the server renders and puts them in <head>.
 *
 * Without this, Emotion writes <style> tags between the elements of the page.
 * If the scripts run before the browser has read all of them, React finds a
 * different page than it expects, reports a hydration error and renders the
 * page again.
 */
export default function EmotionRegistry({ children }: { children: React.ReactNode }) {
  const [{ cache, takeInserted }] = useState(createRegistry)

  useServerInsertedHTML(() => {
    const inserted = takeInserted()
    if (inserted.length === 0) return null

    const css = ({ name }: InsertedStyle) => {
      const style = cache.inserted[name]
      return typeof style === 'string' ? style : ''
    }
    const globals = inserted.filter(({ isGlobal }) => isGlobal)
    const scoped = inserted.filter(({ isGlobal }) => !isGlobal)

    return (
      <>
        {globals.map((style) => (
          <style
            key={style.name}
            data-emotion={`${cache.key}-global ${style.name}`}
            dangerouslySetInnerHTML={{ __html: css(style) }}
          />
        ))}
        {scoped.length > 0 && (
          <style
            data-emotion={`${cache.key} ${scoped.map(({ name }) => name).join(' ')}`}
            dangerouslySetInnerHTML={{ __html: scoped.map(css).join('') }}
          />
        )}
      </>
    )
  })

  return <CacheProvider value={cache}>{children}</CacheProvider>
}

interface InsertedStyle {
  name: string
  isGlobal: boolean
}

function createRegistry() {
  const cache = createCache({ key: 'mui' })
  // Makes Emotion keep the styles in the cache instead of rendering them inline
  cache.compat = true

  let inserted: InsertedStyle[] = []
  const insert = cache.insert
  cache.insert = (selector, serialized, sheet, shouldCache) => {
    if (cache.inserted[serialized.name] === undefined) {
      inserted.push({ name: serialized.name, isGlobal: !selector })
    }
    return insert(selector, serialized, sheet, shouldCache)
  }

  /** The styles added since the last call: the page is sent in several parts. */
  const takeInserted = () => {
    const styles = inserted
    inserted = []
    return styles
  }

  return { cache, takeInserted }
}
