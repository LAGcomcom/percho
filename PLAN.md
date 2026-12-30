# PLAN

## Architecture

1. `packages/backend/src/qinglan/`
   - Native service: config, data paths, audit, prompts, knowledge, experts, skills, update and host compatibility.
   - Pure classifier/recovery logic ported from QingLan without DSH dependencies.
   - Pi `InlineExtension` adapter.
   - Stream gate API consumed by the Percho session event publication chain.
2. `packages/shared/src/qinglan.ts`
   - Shared status, config, action, event, and resource types.
3. `packages/desktop/src/main/ipc/qinglan.ts`
   - Typed IPC registration.
4. `packages/desktop/src/renderer/src/components/qinglan/`
   - First-class workbench page with all ten original functional areas.
5. `packages/desktop/src/renderer/src/stores/qinglan.ts`
   - Environment-bound page state and actions.
6. Existing integration points:
   - backend built-in extension composition
   - backend session event gate
   - shared IPC tables
   - main IPC registration
   - App, Sidebar, navigation, and locale dictionaries.

## Implementation Phases

1. Contract and resource baseline.
2. QingLan service and Pi extension.
3. Stream recovery gate and session integration.
4. Main/shared/renderer IPC bridge.
5. Native page, navigation, and styling.
6. Host compatibility and update controls.
7. Unit, integration, build, and UI verification.
8. Scope audit and closeout.

## Acceptance Criteria

- All original page domains exist in the native page.
- Config, session, tier, prompt, classifier, recovery, knowledge, experts, skills, host controls, audit, update, and undo flows are represented by working handlers.
- No DSH Cordis or localhost HTTP dependency remains in the ported implementation.
- Local and remote sessions bind operations to their execution environment.
- Typecheck and relevant tests pass, or any external environment limitation is reported with the exact failing command.
