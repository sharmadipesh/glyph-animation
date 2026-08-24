import { CSS } from '../config/palette'

type SliderSpec = {
  key: string
  label: string
  min: number
  max: number
  step: number
  get: () => number
  set: (v: number) => void
}

type ToggleSpec = {
  label: string
  get: () => boolean
  set: (v: boolean) => void
}

/**
 * Development control panel.
 *
 * Hand-rolled rather than pulled from a GUI library: it keeps the dependency
 * list at three.js only, and the panel matches the piece's monochrome language.
 * It lives outside #frame, so it is never part of the rendered composition, and
 * main.ts hides it entirely in render mode.
 */
export class DebugControls {
  readonly root: HTMLDivElement
  private body: HTMLDivElement
  private readouts: Array<() => void> = []
  private collapsed = false

  constructor() {
    this.root = document.createElement('div')
    Object.assign(this.root.style, {
      position: 'fixed',
      top: '12px',
      left: '12px',
      width: '244px',
      maxHeight: 'calc(100vh - 24px)',
      overflowY: 'auto',
      background: CSS.panel,
      border: `1px solid ${CSS.line}`,
      borderRadius: '4px',
      color: CSS.high,
      font: '10px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
      zIndex: '10',
      backdropFilter: 'blur(8px)',
      userSelect: 'none',
    } satisfies Partial<CSSStyleDeclaration>)

    const header = document.createElement('div')
    Object.assign(header.style, {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '8px 10px',
      borderBottom: `1px solid ${CSS.line}`,
      cursor: 'pointer',
      color: CSS.peak,
      letterSpacing: '0.08em',
      textTransform: 'uppercase',
    } satisfies Partial<CSSStyleDeclaration>)
    header.innerHTML = `<span>Procedural Glyph Field</span><span data-chev>&mdash;</span>`
    header.onclick = () => {
      this.collapsed = !this.collapsed
      this.body.style.display = this.collapsed ? 'none' : 'block'
      const chev = header.querySelector('[data-chev]')
      if (chev) chev.textContent = this.collapsed ? '+' : '—'
    }
    this.root.appendChild(header)

    this.body = document.createElement('div')
    this.body.style.padding = '4px 10px 12px'
    this.root.appendChild(this.body)

    document.body.appendChild(this.root)
  }

  section(title: string): void {
    const el = document.createElement('div')
    Object.assign(el.style, {
      marginTop: '12px',
      marginBottom: '4px',
      color: CSS.low,
      letterSpacing: '0.1em',
      textTransform: 'uppercase',
      fontSize: '9px',
    } satisfies Partial<CSSStyleDeclaration>)
    el.textContent = title
    this.body.appendChild(el)
  }

  slider(spec: SliderSpec): void {
    const wrap = document.createElement('div')
    wrap.style.margin = '5px 0'

    const row = document.createElement('div')
    Object.assign(row.style, { display: 'flex', justifyContent: 'space-between' })
    const name = document.createElement('span')
    name.textContent = spec.label
    const value = document.createElement('span')
    value.style.color = CSS.peak
    row.append(name, value)

    const input = document.createElement('input')
    input.type = 'range'
    input.min = String(spec.min)
    input.max = String(spec.max)
    input.step = String(spec.step)
    input.value = String(spec.get())
    Object.assign(input.style, {
      width: '100%',
      height: '14px',
      accentColor: CSS.high,
      cursor: 'pointer',
    } satisfies Partial<CSSStyleDeclaration>)

    const fmt = (v: number) => (spec.step >= 1 ? String(Math.round(v)) : v.toFixed(3))
    value.textContent = fmt(spec.get())
    input.oninput = () => {
      const v = parseFloat(input.value)
      spec.set(v)
      value.textContent = fmt(v)
    }
    this.readouts.push(() => {
      const v = spec.get()
      if (document.activeElement !== input) {
        input.value = String(v)
        value.textContent = fmt(v)
      }
    })

    wrap.append(row, input)
    this.body.appendChild(wrap)
  }

  toggle(spec: ToggleSpec): void {
    const btn = document.createElement('button')
    Object.assign(btn.style, {
      display: 'block',
      width: '100%',
      margin: '4px 0',
      padding: '5px 8px',
      textAlign: 'left',
      background: 'transparent',
      border: `1px solid ${CSS.line}`,
      borderRadius: '3px',
      color: CSS.mid,
      font: 'inherit',
      cursor: 'pointer',
    } satisfies Partial<CSSStyleDeclaration>)
    const paint = () => {
      const on = spec.get()
      btn.textContent = `${on ? '●' : '○'}  ${spec.label}`
      btn.style.color = on ? CSS.peak : CSS.low
      btn.style.borderColor = on ? CSS.low : CSS.line
    }
    btn.onclick = () => {
      spec.set(!spec.get())
      paint()
    }
    paint()
    this.readouts.push(paint)
    this.body.appendChild(btn)
  }

  buttons(items: Array<{ label: string; onClick: () => void; active?: () => boolean }>): void {
    const row = document.createElement('div')
    Object.assign(row.style, { display: 'flex', gap: '4px', margin: '5px 0' })
    for (const item of items) {
      const btn = document.createElement('button')
      Object.assign(btn.style, {
        flex: '1',
        padding: '5px 4px',
        background: 'transparent',
        border: `1px solid ${CSS.line}`,
        borderRadius: '3px',
        color: CSS.mid,
        font: 'inherit',
        cursor: 'pointer',
      } satisfies Partial<CSSStyleDeclaration>)
      btn.textContent = item.label
      btn.onclick = item.onClick
      if (item.active) {
        const paint = () => {
          const on = item.active!()
          btn.style.color = on ? CSS.bg : CSS.mid
          btn.style.background = on ? CSS.peak : 'transparent'
          btn.style.borderColor = on ? CSS.peak : CSS.line
        }
        paint()
        this.readouts.push(paint)
      }
      row.appendChild(btn)
    }
    this.body.appendChild(row)
  }

  /**
   * A text field. Inputs are tagged `data-typing` so the global keyboard
   * shortcuts can ignore keystrokes while the user is typing a character or
   * pasting a font URL.
   */
  text(spec: {
    label: string
    value: string
    placeholder?: string
    width?: string
    onInput?: (v: string) => void
    onEnter?: (v: string) => void
  }): { input: HTMLInputElement; set: (v: string) => void } {
    const wrap = document.createElement('div')
    wrap.style.margin = '5px 0'

    const name = document.createElement('div')
    name.textContent = spec.label
    name.style.marginBottom = '3px'

    const input = document.createElement('input')
    input.type = 'text'
    input.value = spec.value
    input.dataset.typing = 'true'
    if (spec.placeholder) input.placeholder = spec.placeholder
    Object.assign(input.style, {
      width: '100%',
      boxSizing: 'border-box',
      padding: '5px 6px',
      background: '#0b0b0b',
      border: `1px solid ${CSS.line}`,
      borderRadius: '3px',
      color: CSS.peak,
      font: 'inherit',
      outline: 'none',
    } satisfies Partial<CSSStyleDeclaration>)
    input.addEventListener('focus', () => (input.style.borderColor = CSS.low))
    input.addEventListener('blur', () => (input.style.borderColor = CSS.line))
    if (spec.onInput) input.addEventListener('input', () => spec.onInput!(input.value))
    if (spec.onEnter) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          spec.onEnter!(input.value)
        }
        e.stopPropagation()
      })
    } else {
      input.addEventListener('keydown', (e) => e.stopPropagation())
    }

    wrap.append(name, input)
    this.body.appendChild(wrap)
    return { input, set: (v: string) => (input.value = v) }
  }

  /** A dropdown. `options` can be replaced later via the returned setter. */
  select(spec: {
    label: string
    options: Array<{ value: string; label: string }>
    value?: string
    onChange: (v: string) => void
  }): { set: (opts: Array<{ value: string; label: string }>, value?: string) => void } {
    const wrap = document.createElement('div')
    wrap.style.margin = '5px 0'
    const name = document.createElement('div')
    name.textContent = spec.label
    name.style.marginBottom = '3px'

    const el = document.createElement('select')
    Object.assign(el.style, {
      width: '100%',
      padding: '4px 6px',
      background: '#0b0b0b',
      border: `1px solid ${CSS.line}`,
      borderRadius: '3px',
      color: CSS.peak,
      font: 'inherit',
      outline: 'none',
    } satisfies Partial<CSSStyleDeclaration>)
    el.addEventListener('keydown', (e) => e.stopPropagation())
    el.addEventListener('change', () => spec.onChange(el.value))

    const fill = (opts: Array<{ value: string; label: string }>, value?: string) => {
      el.textContent = ''
      for (const o of opts) {
        const opt = document.createElement('option')
        opt.value = o.value
        opt.textContent = o.label
        el.appendChild(opt)
      }
      if (value !== undefined) el.value = value
    }
    fill(spec.options, spec.value)

    wrap.append(name, el)
    this.body.appendChild(wrap)
    return { set: fill }
  }

  /** A one-line status line whose text and colour are set imperatively. */
  status(): { set: (text: string, kind?: 'idle' | 'busy' | 'ok' | 'error') => void } {
    const el = document.createElement('div')
    Object.assign(el.style, {
      margin: '6px 0',
      padding: '5px 7px',
      border: `1px solid ${CSS.line}`,
      borderRadius: '3px',
      color: CSS.low,
      minHeight: '13px',
      whiteSpace: 'normal',
      lineHeight: '1.4',
    } satisfies Partial<CSSStyleDeclaration>)
    this.body.appendChild(el)
    return {
      set: (text: string, kind: 'idle' | 'busy' | 'ok' | 'error' = 'idle') => {
        el.textContent = text
        el.style.color =
          kind === 'error' ? '#ff7a5c' : kind === 'ok' ? CSS.peak : kind === 'busy' ? CSS.high : CSS.low
        el.style.borderColor = kind === 'error' ? '#5c2a20' : CSS.line
      },
    }
  }

  /** A live text readout, repainted every frame. */
  readout(get: () => string): void {
    const el = document.createElement('div')
    Object.assign(el.style, {
      margin: '6px 0',
      padding: '6px 8px',
      background: '#0b0b0b',
      border: `1px solid ${CSS.line}`,
      borderRadius: '3px',
      color: CSS.mid,
      whiteSpace: 'pre',
      fontSize: '9.5px',
      lineHeight: '1.55',
    } satisfies Partial<CSSStyleDeclaration>)
    this.readouts.push(() => {
      const next = get()
      if (el.textContent !== next) el.textContent = next
    })
    this.body.appendChild(el)
  }

  /** A scrub bar for the timeline. */
  scrubber(get: () => number, set: (v: number) => void, duration: number): void {
    const input = document.createElement('input')
    input.type = 'range'
    input.min = '0'
    input.max = String(duration)
    input.step = '0.01'
    Object.assign(input.style, {
      width: '100%',
      height: '14px',
      accentColor: CSS.peak,
      cursor: 'pointer',
      margin: '4px 0',
    } satisfies Partial<CSSStyleDeclaration>)
    input.oninput = () => set(parseFloat(input.value))
    this.readouts.push(() => {
      if (document.activeElement !== input) input.value = String(get())
    })
    this.body.appendChild(input)
  }

  element(el: HTMLElement): void {
    this.body.appendChild(el)
  }

  update(): void {
    for (const r of this.readouts) r()
  }

  setVisible(visible: boolean): void {
    this.root.style.display = visible ? 'block' : 'none'
  }
}
