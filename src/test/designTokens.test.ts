import { describe, expect, it } from 'vitest'

import stylesheet from '../index.css?raw'

describe('design tokens', () => {
  it('defines every CSS variable used without a fallback', () => {
    const css = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '')
    const definitions = new Set(Array.from(css.matchAll(/(--[\w-]+)\s*:/g), ([, name]) => name))
    const references = new Set(Array.from(css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g), ([, name]) => name))

    expect([...references].filter((name) => !definitions.has(name))).toEqual([])
  })
})
