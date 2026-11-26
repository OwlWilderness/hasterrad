# Hasterrad shared login playtest

**Preview on this Mac:** <http://127.0.0.1:18720/> (also `/asteroids.html`). It uses the actual packaged Hasterrad app and a disposable, loopback-only OIDC fixture at `http://localhost:18721/fixture`. It uses no live service, credentials, or existing score data. Restart from this release directory with `node qualification/shared-login-preview.mjs`; Ctrl-C stops a foreground run and removes its synthetic SQLite files. The port is intentionally not exposed to a physical phone or another machine.

## Try it

1. Open the game and choose **Start flight** as a guest. No sign-in is required. Return to the start screen, or use another tab, for the steps below.
2. Select **SSO / Shared login** next to the legacy provider buttons, then **Choose sign-in method**. On the synthetic issuer, select **Cancel sign-in**. You should be signed out on return. In a browser that allows the chooser window, the original game document is not reloaded.
3. Start the chooser again and select **Simulate delayed approval (expire then approve A)**. It advances only the fixture clock past the five-minute RP challenge. The widget should report that sign-in was not completed; choose **Choose sign-in method** again directly, without a manual reload. If the browser blocks the chooser window, the same-tab fallback returns to the root route with the widget reopened.
4. **Approve synthetic account A**, select **Return to flight**, and check **My Scores** for `731`, not `409`. The two synthetic accounts intentionally have the same display label. Reopen **SSO**, select **Sign out**, and verify **My Scores** disappears. Choose **Approve synthetic account B** on the next attempt: **My Scores** should show `409`, not `731`. Sign out and return to A to see `731` again. Top Five is public and separate from My Scores. These are verified-shape seeded fixture rows, not new replay proofs, save slots, or imported records.

## Integration boundary

- Default off. The host uses the existing same-origin account controller, session, CSRF, logout, and score-history API. Existing Urbit, RemiliaNET, and Ethereum buttons are not replaced. The widget starts a generic issuer chooser, does not enable provider-specific buttons, and reports no upstream provider; the reviewed `openid` contract supplies a pairwise subject, not a display name. The app uses a generic label and a separate app-local identity namespace; it does not link/migrate existing accounts or grant any provider-specific playfield abilities.
- Disposable registration: `synthetic-hasterrad-rp`, exact callback `http://127.0.0.1:18720/auth/shared-login/callback`. The fixture checks the explicit client, exact callback, S256 PKCE, and confidential client authentication; signs RS256 ID tokens; and uses distinct loopback sites for the issuer and RP. It is a synthetic protocol fixture, not a rehearsal of the actual shared issuer or its upstream providers.
- **Proposed callback only, not registered:** `https://hasterrad.quantumtekh.com/auth/shared-login/callback` if the owner uses the release's existing default public app origin. For any other approved app origin the redirect must be exactly that origin plus `/auth/shared-login/callback`. Leave `HASTERRAD_SHARED_LOGIN_ENABLED` unset until there is an explicit registration. The opt-in adapter requires explicit `HASTERRAD_SHARED_LOGIN_ISSUER`, `HASTERRAD_SHARED_LOGIN_CLIENT_ID`, and `HASTERRAD_SHARED_LOGIN_CLIENT_SECRET`; it assumes the reviewed confidential-client `client_secret_basic`, RS256, pairwise-subject/`openid` contract. No production issuer URL, client ID, or credential is supplied. Logout is local to Hasterrad, not a shared-issuer or upstream session revocation.
- Public runtime widget files, notices, and artwork are byte copies from the reviewed `radsigdor-ui-fixes-v1/source-artifacts-final/widget-source.tar` provenance archive (SHA-256 `0e6be9d02aa565163596a411d98cc0d4153d7c567df4bec4d90ddc8db99bee51`). The manifest covers both public trees. This is source/package-context acceptance, not a built image, native DAppNode rehearsal, issuer enrollment, production access, or deployment.

## Repeat the browser check

From this release directory on a test machine, replace the documented placeholders with machine-local absolute paths. Playwright is test-only and may be installed offline:

```sh
export TMPDIR='<real-path scratch directory outside the source tree>'
export HASTERRAD_TEST_CHROMIUM='<Brave or Chromium executable>'
export HASTERRAD_TEST_PLAYWRIGHT='<playwright package index.mjs>'
node --test qualification/tests/shared-login-browser.test.mjs
node qualification/sync-public.mjs
```

The iPhone mini case uses Chromium mobile/touch emulation and pre-scroll hit targets, not Safari or a physical iPhone. Lifecycle tests dispatch focus, visibility, and a persisted `pageshow` event in a real browser; the last verifies the handler, not actual BFCache restoration.
