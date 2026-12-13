// Chat PRs · standalone Hermes Desktop plugin, loaded as plain ESM.
import { atom, Codicon, Dialog, DialogContent, DialogDescription, DialogTitle, host,
  icons, PALETTE_AREA, queryClient, useComposerSession, useQuery, useValue } from '@hermes/plugin-sdk'
import { createElement as h, useEffect, useState } from 'react'

const ID = 'chat-prs'
const states = {
  open: ['Open', 'git-pull-request', '--ui-green'],
  draft: ['Draft', 'git-pull-request-draft', '--ui-text-tertiary'],
  merged: ['Merged', 'git-merge', '--ui-purple'],
  closed: ['Closed', 'git-pull-request-closed', '--ui-red'],
  unknown: ['Unavailable', 'question', '--ui-text-tertiary'],
  pending: ['Checking', 'clock', '--ui-text-tertiary']
}
const links = /(?<![\w./@:-])(?:https?:\/\/)?(?:www\.)?github\.com\/([a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38})\/([\w.-]{1,100})\/pull\/([1-9]\d{0,9})(?![\w-])/gi
const qualified = /(?<![\w./@:-])([a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38})\/([\w.-]{1,100})#([1-9]\d{0,9})(?![\w-])/gi

// Ignore search results, source code returned by tools and internal reasoning. A
// successful gh create often returns the only copy of a URL in a conversation.
function visibleText(row) {
  if (row.role === 'user' || row.role === 'assistant') return row.text ?? row.content
  if (row.role !== 'tool' || row.name !== 'terminal') return ''
  let result = row.content ?? row.text
  if (typeof result === 'string') {
    try { result = JSON.parse(result) } catch { /* Plain terminal output. */ }
  }
  if (result?.exit_code != null && result.exit_code !== 0) return ''
  const output = result?.output ?? result
  if (typeof output !== 'string') return ''
  if (/\bgh\s+pr\s+create\b/.test(row.args?.command ?? '')) return output
  return /^https:\/\/github\.com\/[^\s]+\/pull\/\d+\/?$/i.test(output.trim()) ? output : ''
}

export function collect(rows, previous = []) {
  const found = new Map(previous.map(ref => [ref.key, ref]))
  for (const row of rows) {
    const text = visibleText(row)
    if (typeof text !== 'string') continue
    for (const pattern of row.role === 'tool' ? [links] : [links, qualified]) {
      for (const [, owner, repo, digits] of text.matchAll(pattern)) {
        if (repo === '.' || repo === '..' || Number(digits) > 2147483647) continue
        const key = `${owner}/${repo}#${digits}`.toLowerCase()
        const prior = found.get(key)
        if (prior && (prior.explicit || pattern === qualified)) continue
        found.set(key, { owner, repo, number: Number(digits), key, explicit: pattern === links })
      }
    }
  }
  return [...found.values()]
}

function onSocket(owner) {
  return owner.connectionId === host.state.connectionId.get() && owner.profile === host.state.gatewayProfile.get()
}

// Forward cursors let us read only new rows after a turn. A rewind or
// compression can reset the cursor; never carry associations across a reset.
export async function scan(owner, sid, previous, signal) {
  let { cursor, refs = [] } = previous ?? {}
  let route
  if (!onSocket(owner)) {
    const routes = await host.profileRoutes(owner.connectionId)
    route = routes.find(r => r.connectionId === owner.connectionId && r.profile === owner.profile)
    if (!route) throw new Error('Chat route unavailable')
  }
  for (let i = 0; i < 6; i++) {
    signal.throwIfAborted()
    const params = { session_id: sid, order: 'oldest', limit: 150, ...(cursor && { cursor }) }
    if (!route && !onSocket(owner)) throw new Error('Chat connection changed')
    const page = await (route ? host.requestProfile(route, 'session.transcript', params, 15000)
      : host.request('session.transcript', params, 15000))
    signal.throwIfAborted()
    if (page.session_id !== sid || !Array.isArray(page.rows)) throw new Error('Unexpected transcript')
    refs = collect(page.rows, page.reset ? [] : refs)
    cursor = page.next_cursor
    if (!cursor || !page.rows.length) return { refs, cursor, more: false }
  }
  return { refs, cursor, more: true }
}

// The SDK only exposes REST under a plugin's own namespace. Reuse Desktop's
// read-only, owner-scoped link preview, including its auth, cache and budget.
async function preview(owner, ref) {
  const params = new URLSearchParams({ owner: ref.owner, repo: ref.repo, number: ref.number })
  const data = await window.hermesDesktop.api({ connectionId: owner.connectionId, profile: owner.profile,
    method: 'GET', path: `/api/git/github-pr?${params}`, passive: true, timeoutMs: 15000 })
  if (data?.number !== ref.number || !['open', 'draft', 'merged', 'closed'].includes(data.state)) {
    throw new Error('Invalid preview')
  }
  return { title: data.title, state: data.state }
}

export async function statuses(owner, refs, signal) {
  const results = {}
  let next = 0
  async function worker() {
    while (next < refs.length) {
      signal.throwIfAborted()
      const ref = refs[next++]
      try {
        results[ref.key] = await queryClient.fetchQuery({ queryKey: [ID, 'pr', owner, ref.key],
          queryFn: () => preview(owner, ref), staleTime: 60000, retry: false })
      } catch {
        // A qualified issue reference is only a PR if GitHub confirms it.
        results[ref.key] = { state: 'unknown' }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, refs.length) }, worker))
  return results
}

const muted = 'var(--ui-text-tertiary)'
const inline = { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }
const button = 'rounded-md hover:bg-(--chrome-action-hover) focus-visible:outline-ring'
const url = ref => `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`

// Desktop stacks composer.top below the follow-up group. Share its unused end
// only when the whole strip fits. Never move or restyle another contribution.
function fitBesideActions(strip) {
  const surface = strip.parentElement
  if (surface.dataset.slot !== 'composer-fade') return

  // Actions mount independently of PR discovery. Their shortcuts also change
  // width as the draft changes, even when the composer itself hasn't resized.
  let resize
  const siblings = new MutationObserver(watch)
  function watch() {
    resize?.disconnect()
    siblings.disconnect()
    siblings.observe(surface, { childList: true })
    strip.style.marginTop = ''
    const group = strip.previousElementSibling
    if (!group?.matches('[role="group"]')) return
    siblings.observe(group, { childList: true })
    const actions = [...group.children]
    if (!actions.length || !actions.every(el => el.matches('button'))) return

    resize = new ResizeObserver(() => {
      const box = strip.getBoundingClientRect()
      const row = group.getBoundingClientRect()
      const fits = row.height > 0 && actions.every(action => {
        const rect = action.getBoundingClientRect()
        return rect.height === row.height && rect.right + 12 <= box.left
      })
      const gap = parseFloat(getComputedStyle(surface).rowGap) || 0
      strip.style.marginTop = fits ? `-${gap + (row.height + box.height) / 2}px` : ''
    })
    resize.observe(strip)
    resize.observe(group)
    for (const action of actions) resize.observe(action)
  }
  watch()
  return () => { siblings.disconnect(); resize?.disconnect() }
}

function badge(state) {
  const [label, name, token] = states[state]
  return h('span', { style: { ...inline, gap: 4, flexShrink: 0, color: `var(${token})`, fontWeight: 550 } },
    h(Codicon, { name, size: '0.85rem' }), label)
}

function row(ctx, ref) {
  const name = `${ref.owner}/${ref.repo}#${ref.number}`
  return h('button', { key: ref.key, type: 'button', className: button, title: url(ref),
    style: { ...inline, gap: 14, width: '100%', textAlign: 'left', padding: '9px 8px' },
    onClick: async () => {
      if (!await ctx.os.openExternal(url(ref))) host.notify({ kind: 'error', message: 'Could not open GitHub.' })
    } },
    h('span', { style: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' } },
      h('span', { style: { display: 'block', fontSize: 13, fontWeight: 500 } }, ref.title || name),
      ref.title && h('span', { style: { fontSize: 11, color: muted } }, name)),
    badge(ref.state), h(Codicon, { name: 'link-external', size: '0.75rem' }))
}

function ChatPRs({ ctx, owner, sid, opened }) {
  const online = useValue(host.state.gateway) === 'open'
  const busy = useValue(host.state.busy)
  const open = useValue(opened)
  const [limit, setLimit] = useState(20)
  const ready = Boolean(online && owner?.connectionId && sid)
  const key = [ID, 'chat', owner, sid]
  const history = useQuery({ queryKey: key, enabled: ready, retry: false,
    queryFn: ({ signal }) => scan(owner, sid, queryClient.getQueryData(key), signal),
    refetchInterval: query => query.state.data?.more ? 500 : busy ? 12000 : 90000,
    staleTime: 3000 })
  useEffect(() => {
    if (ready) void history.refetch({ cancelRefetch: false })
  }, [ready, busy, history.refetch])
  const refs = history.data?.refs ?? []
  const visible = refs.slice(-limit).reverse()
  const status = useQuery({ queryKey: [ID, 'states', owner, visible.map(r => r.key)],
    enabled: ready && visible.length > 0, retry: false, staleTime: 60000, refetchInterval: 300000,
    queryFn: ({ signal }) => statuses(owner, visible, signal) })
  const items = visible.map(ref => ({ ...ref, ...(status.data?.[ref.key] ??
    queryClient.getQueryData([ID, 'pr', owner, ref.key]) ?? { state: 'pending' }) }))
    .filter(r => r.explicit || !['unknown', 'pending'].includes(r.state))
    .sort((a, b) => Number(['closed', 'merged'].includes(a.state)) - Number(['closed', 'merged'].includes(b.state)))
  const more = refs.length > limit
  const message = !sid ? 'No pull requests in this chat yet.' : !online ? 'Offline. Status may be out of date.'
    : !owner ? 'Waiting for this chat’s connection.' : history.isError ? 'Could not read this chat. Try again.'
    : history.isPending || history.data.more ? 'Checking chat history…'
    : status.isFetching ? 'Checking GitHub…' : !items.length ? 'No PR links found. Paste a GitHub pull request URL in this chat.'
    : items.some(r => r.state === 'unknown') ? 'Some statuses are unavailable. Check GitHub access or retry.'
    : 'Select a pull request to open it on GitHub.'

  const total = `${items.length}${more || history.data?.more ? '+' : ''} PR${items.length === 1 && !more ? '' : 's'}`
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [ID, 'pr', owner], refetchType: 'none' })
    await history.refetch()
    if (visible.length) await status.refetch()
  }
  return h(Dialog, { open, onOpenChange: value => opened.set(value) },
    (items.length > 0 || more) && h('button', { type: 'button', className: button, 'aria-haspopup': 'dialog',
      'aria-label': `Show pull requests in this chat: ${total}`, onClick: () => opened.set(true),
      title: items.map(r => `${r.owner}/${r.repo}#${r.number} · ${states[r.state][0]}${r.title ? ` · ${r.title}` : ''}`).join('\n'),
      ref: fitBesideActions,
      style: { ...inline, alignSelf: 'flex-end', gap: 12, maxWidth: '100%', width: 'fit-content', padding: '1px 8px', fontSize: '0.6875rem',
        whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } },
      h('span', { style: { ...inline, flexWrap: 'wrap', justifyContent: 'flex-end', alignContent: 'flex-start',
        height: '1.125rem', lineHeight: '1.125rem', gap: 12, overflow: 'hidden' } },
        h('span', { style: { ...inline, flexShrink: 0, fontWeight: 600 } }, total, h(Codicon, { name: 'chevron-down', size: '0.75rem' })),
        items.map(r => h('span', { key: r.key, style: { ...inline, flexShrink: 0 } }, `#${r.number}`, badge(r.state)))),
      (!online || history.isError) && 'Stale'),
    h(DialogContent, { style: { width: 'min(560px, 94vw)', maxWidth: '94vw' } },
      h('div', { style: { ...inline, gap: 10, paddingRight: 28 } }, h(DialogTitle, null, 'Pull requests in this chat'),
        h('button', { type: 'button', className: button, 'aria-label': 'Refresh pull requests', title: 'Refresh from Hermes’ GitHub preview cache',
          disabled: !ready || history.isFetching || status.isFetching, onClick: refresh, style: { padding: 4, color: muted } }, h(icons.RefreshCw, { size: 14 }))),
      h(DialogDescription, { style: { fontSize: 12 } }, message),
      h('div', { style: { overflowY: 'auto', maxHeight: '56vh', fontSize: 12, margin: '0 -6px' } },
        items.map(ref => row(ctx, ref)), more && h('button', { type: 'button', className: button,
          style: { padding: 8 }, onClick: () => setLimit(n => n + 20) }, 'Show earlier references'))))
}

function FocusedComposer({ ctx, opened }) {
  const composer = useComposerSession()
  const runtime = useValue(host.state.focusedSessionId)
  const sid = useValue(host.state.focusedStoredSessionId)
  const owner = useValue(host.state.focusedSessionOwner)
  if (composer.sessionId !== runtime || (sid && composer.storedSessionId !== sid && !runtime)) return null
  return h(ChatPRs, { key: JSON.stringify([owner, sid]), ctx, owner, sid, opened })
}

export default {
  id: ID, name: 'Chat PRs', version: '1.0.1',
  description: 'GitHub pull requests mentioned in this chat, with their current status above the composer.',
  register(ctx) {
    const opened = atom(false)
    ctx.register({ id: 'strip', area: 'composer.top', render: () => h(FocusedComposer, { ctx, opened }) })
    ctx.register({ id: 'shortcut', area: 'composer.actions', order: 9,
      render: () => h('button', { type: 'button', className: button, 'aria-haspopup': 'dialog',
        title: 'Show pull requests in this chat', 'aria-label': 'Chat PRs', onClick: () => opened.set(true),
        style: { ...inline, gap: 4, flexShrink: 0, padding: '4px 6px', color: muted, fontSize: 12 } },
        h(Codicon, { name: 'git-pull-request', size: '0.9rem' }), 'PRs') })
    ctx.register({ id: 'show', area: PALETTE_AREA, data: { id: `${ID}.show`, label: 'Show pull requests in this chat',
      keywords: ['github', 'prs', 'status'], icon: icons.GitBranch, run: () => opened.set(true) } })
  }
}
