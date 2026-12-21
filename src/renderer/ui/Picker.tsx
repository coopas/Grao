import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, Search, type LucideIcon } from 'lucide-react'
import type { ArtName } from '@shared/art-manifest'
import { Art } from './Art'
import styles from './Picker.module.css'

export interface PickerOption<V extends string | number = string | number> {
  value: V
  label: string
  /** Arte mostrada à esquerda; sem arte, o ícone em círculo pastel do substituto. */
  art?: ArtName
  icon?: LucideIcon
  /** 1 = subcategoria, recuada sob a mãe. */
  depth?: 0 | 1
  /** Texto pequeno à direita (ex.: "arquivada"). */
  hint?: string
  /** Opções com grupo entram sob um título (ex.: "Arquivadas"), no fim da lista. */
  group?: string
  /** Outros nomes que a busca também acha (ex.: os apelidos de um banco). */
  keywords?: string[]
}

interface PickerProps<V extends string | number> {
  options: PickerOption<V>[]
  value: V | null
  onChange(value: V): void
  placeholder: string
  /** Id do rótulo externo; o nome do botão é rótulo + valor escolhido. */
  labelledBy?: string
  /** Rótulo próprio quando não há rótulo visível (filtros). */
  label?: string
  searchable?: boolean
  searchPlaceholder?: string
  /** `field`: campo de formulário, lista abre embaixo empurrando o resto; `filter`: botão compacto com lista flutuante. */
  variant?: 'field' | 'filter'
  active?: boolean
  invalid?: boolean
  describedBy?: string
  empty?: ReactNode
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR')

/** Seletor com busca por digitação e arte em cada opção. Teclado: setas, Enter, Esc. */
export function Picker<V extends string | number>({
  options,
  value,
  onChange,
  placeholder,
  labelledBy,
  label,
  searchable = false,
  searchPlaceholder = 'Buscar',
  variant = 'field',
  active = false,
  invalid = false,
  describedBy,
  empty = 'Nada encontrado'
}: PickerProps<V>) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // Escolha feita com o mouse: o foco volta ao botão sem o anel de foco do teclado.
  const [pointerFocus, setPointerFocus] = useState(false)
  const listId = useId()
  const valueId = useId()

  const selected = options.find((o) => o.value === value) ?? null
  const shown = useMemo(() => {
    const q = fold(query.trim())
    if (!q) return options
    return options.filter((o) => fold(o.label).includes(q) || (o.keywords ?? []).some((k) => fold(k).includes(q)))
  }, [options, query])

  function openList(initialQuery = ''): void {
    setQuery(initialQuery)
    const index = initialQuery ? 0 : Math.max(0, options.findIndex((o) => o.value === value))
    setCursor(index)
    setOpen(true)
  }

  function close(refocus: boolean): void {
    setOpen(false)
    setQuery('')
    if (refocus) triggerRef.current?.focus()
  }

  function choose(option: PickerOption<V>, byPointer = false): void {
    onChange(option.value)
    setPointerFocus(byPointer)
    close(true)
  }

  // Foco vai para a busca (ou para a lista) assim que abre, com a lista inteira à vista.
  useEffect(() => {
    if (!open) return
    if (searchable) searchRef.current?.focus({ preventScroll: true })
    else listRef.current?.focus({ preventScroll: true })
    panelRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [open, searchable])

  // Clique fora fecha.
  useEffect(() => {
    if (!open) return
    function onDown(event: MouseEvent): void {
      if (!rootRef.current?.contains(event.target as Node)) close(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // Opção ativa sempre visível.
  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [cursor, open])

  function onListKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCursor((c) => (shown.length ? (c + step + shown.length) % shown.length : 0))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setCursor(event.key === 'Home' ? 0 : Math.max(0, shown.length - 1))
    } else if (event.key === 'Enter') {
      // Enter escolhe a opção; não envia o formulário.
      event.preventDefault()
      event.stopPropagation()
      const option = shown[cursor]
      if (option) choose(option)
    } else if (event.key === 'Escape') {
      // Esc fecha só a lista, não a gaveta.
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'Tab') {
      close(false)
    } else if (searchable && event.target === listRef.current && event.key.length === 1) {
      searchRef.current?.focus()
    }
  }

  function onTriggerKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openList()
    } else if (searchable && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Digitar com o botão em foco já começa a busca.
      event.preventDefault()
      openList(event.key)
    }
  }

  const activeId = open && shown[cursor] ? `${listId}-${cursor}` : undefined

  return (
    <div ref={rootRef} className={styles.root} data-variant={variant}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        data-open={open || undefined}
        data-active={active || undefined}
        data-pointer-focus={pointerFocus || undefined}
        onBlur={() => setPointerFocus(false)}
        aria-invalid={invalid || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={labelledBy ? `${labelledBy} ${valueId}` : undefined}
        aria-label={labelledBy ? undefined : label}
        aria-describedby={describedBy}
        onClick={() => (open ? close(false) : openList())}
        onKeyDown={(event) => {
          setPointerFocus(false)
          onTriggerKey(event)
        }}
      >
        {variant === 'field' && selected && <OptionArt option={selected} size={28} />}
        <span id={valueId} className={selected && variant === 'field' ? styles.value : styles.placeholder}>
          {variant === 'field' ? (selected?.label ?? placeholder) : placeholder}
        </span>
        {variant === 'filter' && active && <span className={styles.dot} aria-hidden />}
        <ChevronDown size={16} strokeWidth={1.75} className={styles.chevron} aria-hidden />
      </button>

      {open && (
        <div ref={panelRef} className={styles.panel}>
          {searchable && (
            <div className={styles.search}>
              <Search size={15} strokeWidth={1.75} aria-hidden />
              <input
                ref={searchRef}
                type="text"
                role="combobox"
                aria-label={searchPlaceholder}
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={activeId}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                placeholder={searchPlaceholder}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setCursor(0)
                }}
                onKeyDown={onListKey}
              />
            </div>
          )}
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            tabIndex={searchable ? -1 : 0}
            aria-labelledby={labelledBy}
            aria-label={labelledBy ? undefined : label}
            aria-activedescendant={searchable ? undefined : activeId}
            className={styles.list}
            onKeyDown={onListKey}
          >
            {shown.length === 0 && <li className={styles.empty}>{empty}</li>}
            {sections(shown).map((section) => {
              const items = section.options.map(({ option, index }) => {
                const isSelected = option.value === value
                return (
                  <li
                    key={String(option.value)}
                    id={`${listId}-${index}`}
                    data-index={index}
                    role="option"
                    aria-selected={isSelected}
                    className={styles.option}
                    data-active={index === cursor || undefined}
                    data-depth={query ? undefined : option.depth || undefined}
                    onMouseMove={() => setCursor(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(option, true)}
                  >
                    <OptionArt option={option} size={option.depth && !query ? 26 : 30} />
                    <span className={styles.optionLabel}>{option.label}</span>
                    {option.hint && <span className={styles.hint}>{option.hint}</span>}
                    {isSelected && <Check size={16} strokeWidth={2} className={styles.check} aria-hidden />}
                  </li>
                )
              })
              if (!section.group) return <Fragment key="geral">{items}</Fragment>
              // Grupo anunciado pelo leitor de tela (ex.: "Arquivadas"), com título visível.
              return (
                <li key={section.group} role="presentation" className={styles.groupBox}>
                  <span className={styles.group} aria-hidden>
                    {section.group}
                  </span>
                  <ul role="group" aria-label={section.group} className={styles.groupList}>
                    {items}
                  </ul>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/** Opções seguidas do mesmo grupo ficam juntas; as sem grupo, soltas. */
function sections<V extends string | number>(options: PickerOption<V>[]) {
  const out: { group?: string; options: { option: PickerOption<V>; index: number }[] }[] = []
  options.forEach((option, index) => {
    const last = out[out.length - 1]
    if (last && last.group === option.group) last.options.push({ option, index })
    else out.push({ group: option.group, options: [{ option, index }] })
  })
  return out
}

function OptionArt({ option, size }: { option: PickerOption; size: number }) {
  if (option.art && option.icon) return <Art name={option.art} size={size} fallbackIcon={option.icon} label="" />
  if (option.icon) {
    const Icon = option.icon
    return (
      <span className={styles.icon} style={{ width: size, height: size }} aria-hidden>
        <Icon size={Math.round(size * 0.5)} strokeWidth={1.75} />
      </span>
    )
  }
  return null
}
