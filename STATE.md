# STATE

## Goal

Port dsh-QingLanPierce into Percho as a native Pi 1.10.0 extension with a first-class workbench page, typed backend IPC, response recovery, resource library, and host compatibility controls.

## Current Status

- Status: implementation complete, verified 2026-12-28
- Source baseline: Percho working tree at `D:\逆向-1\percho`
- QingLan source: `C:\Users\comco\AppData\Local\Temp\dsh-QingLanPierce-review`
- Pi SDK reference: `D:\逆向-1\tmp\pi-sdk-1.10.0\package`

## Decisions

- Keep QingLan pure classification, lexicon, notation, knowledge, expert, skill, and audit concepts.
- Replace all DSH Cordis, `/qinglan-api`, `client.js`, and DSH ASAR-specific adapters.
- Expose the control surface through Percho typed shared IPC and environment-bound backend handlers.
- Implement the visible page as a first-class Percho workbench view, not an iframe or generic settings panel.
- Use Pi events: `input`, `before_agent_start`, `turn_end`, `agent_settled`, `resources_discover`, and `session_*`.
- Add a Percho backend stream gate because Pi 1.10.0 does not expose mutable assistant stream output.

## Verification

- Backend, shared, and desktop typechecks.
- QingLan classifier/config/resource/security unit tests.
- Pi isolated-session integration tests.
- Percho backend tests for IPC routing and stream gate.
- Renderer tests for native page state and actions.
- Production build plus desktop screenshot/manual smoke where the environment permits.

## Verification Evidence (2026-12-28)

- `npm run typecheck` — backend / desktop / shared all pass.
- `npx vitest run test/qinglan --root packages/backend` — 7 files, 59 tests passed.
- `npx vitest run test/qinglan test/read-only-view.test.ts --root packages/backend` — 8 files, 65 tests passed (read-only inspection keeps zero ModelRuntime creation).
- `npx vitest run src/renderer/src/components/qinglan --root packages/desktop` — 2 tests passed.
- `npm run build -w packages/desktop` — electron-vite build succeeded (main / preload / renderer emitted to `packages/desktop/out`).
- CDP UI smoke (`D:\逆向-1\tmp\gate-smoke-result-4.json`) — 7/7 checks passed; 10/10 tabs navigate; zero console errors/exceptions; diagnostics show `回溯（rewind）：已绑定 percho-session` and stream gate installed on `ModelRuntime.streamSimple`.
- Full backend suite (`npx vitest run --root packages/backend`) reaches the end without reported test failures but exits 1 on an unhandled `ERR_IPC_CHANNEL_CLOSED` rejection raised by Vitest's tinypool worker teardown; targeted groups covering the changed areas pass. Treat as environment/test-runner limitation, not an application failure.

## Host Compatibility Notes

- `PiBackendOptions.hostPatchRoot` (optional) forwards an explicit host scope; otherwise `detectHostRoot()` probes `QINGLAN_HOST_ROOT` → `DSH_INSTALL_DIR` (asar swapped for unpacked sibling) → executable resources → `DSH_HOME/host`.
- Stream gate installs on the `ModelRuntime` prototype at backend construction, so status is `connected` from startup without creating a ModelRuntime (read-only inspection stays model-free).
- Rewind adapter binds `percho-session` over the live SessionManager branch; `recallMessage` performs the actual branch/leaf rewrite.

## Risks

- The repository is a source snapshot without `.git`; preserve unrelated files and use compile/test evidence instead of Git diff review.
- Remote environment behavior is local-first by default and must not silently fall back to the local host.

## ARTEX multi-platform management (2026-12-28)

Goal: add native ARTEX multi-platform management to Percho (platform repo with safeStorage, ARTEX HTTP client, Pi `artx_*` tools with `@平台名` routing and write confirmation, standalone workbench page + sidebar entry).

### Implementation

- Shared types: `packages/shared/src/artex.ts`; IPC: `ARTEX_CHANNELS` in `packages/shared/src/ipc-channels.ts` (desktop scope).
- Backend: `packages/backend/src/artex/{client,platforms,service,pi-extension}.ts` — `ArtexClient` (Bearer agent.token, `/api/agent/*`), platform resolution (`@name` / natural name / explicit / single fallback), Pi extension with `artx_list_platforms` + 13 read tools + 6 write tools (dispatch with `ctx.ui.confirm`).
- PiBackend option `artexPlatforms?: ArtexPlatformProvider` injected from desktop main; extension factory `artex-platforms`.
- Desktop main: `packages/desktop/src/main/artex-platforms.ts` (JsonStore at `<userData>/artex-platforms.json`, inline tokens encrypted via Electron safeStorage, file mode reads agent.token), IPC `packages/desktop/src/main/ipc/artex.ts`, wired in `index.ts` + `ipc/index.ts`.
- Renderer: `components/artex/` (`ArtexPage`, `PlatformDialog`, `ImportPlatformsDialog`, `PlatformDetails`, `shared`, `client`), `stores/artex-navigation.ts`, sidebar entry `data-artex-entry`, App route `data-artex-page`.

### Verification evidence

- `npm run typecheck` — backend / desktop / shared pass.
- `npx vitest run test/artex-platforms.test.ts test/artex-client.test.ts test/artex-extension.test.ts --root packages/backend` — 18 passed.
- `npx vitest run src/main/artex-platforms.test.ts --root packages/desktop` — 5 passed (encryption-at-rest, duplicate names, token keep/file mode, health persistence, import/delete).
- `npx vitest run src/renderer/src/components/artex/ArtexPage.test.tsx --root packages/desktop` — 3 passed.
- `npx vitest run src/renderer/src/components/sidebar/SidebarHeader.test.tsx --root packages/desktop` — 1 passed.
- `npx vitest run test/read-only-view.test.ts --root packages/backend` — 7 passed.
- `npm run build -w packages/desktop` — electron-vite build ok.
- Local electron-builder packaging to `D:\逆向-1\dist\percho-0.7.8-artex` (win-unpacked / zip / nsis) succeeded; temp runtime manifest + builder config removed afterwards (not part of repo).
- CDP UI smoke on dev build and packaged `win-unpacked/Percho.exe` (fake ARTEX server on 127.0.0.1:59999): sidebar entry, page mount, add dialog, save platform (token ciphertext on disk, no plaintext in page), edit dialog, delete confirm, test connection (online v0.9.9), detail tabs (overview/tasks/findings/approvals/traffic); zero console errors/exceptions.
- Known pre-existing unrelated failure: `src/renderer/src/import-cycles.test.ts` 3 fixture assertions fail on Windows path separator (`folder\\index.tsx` vs `folder/index.tsx`).
