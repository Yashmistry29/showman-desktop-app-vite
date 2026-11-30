# Showman Tailors

Showman Tailors is a desktop application built with Electron, React, and Vite for managing tailoring-shop customers and jobs.

## Features

- Sign in and create user accounts; administrator roles are assigned in the backend.
- Create and update customer and employee records.
- Create tailoring jobs with customer measurements, garment details, prices, and return dates.
- Find and review jobs on the dashboard using customer-name or date searches.
- View job receipts in a separate window and print them.
- Back up and restore application data.
- View and update shirt and pant prices.

## Application workflow

1. Sign in with an account registered through the app.
2. Use the dashboard to search existing jobs, or use the application menu to open customer, employee, job, and price screens.
3. Create a job by selecting or entering customer details, adding measurements and garment information, then submitting it with a return date.
4. Open a job receipt from the job list to review or print it.
5. Administrators can use Backup/Restore to download a ZIP backup or select a backup file to restore. Restore requires confirmation after file selection; Cancel is the default and sends no restore request.

The app uses hash-based routes so it can load the same React screens in development and from the packaged `dist/index.html`.

## Authentication and roles

Login and account creation send credentials in request bodies, not URL query parameters.
Account creation requires an existing authenticated session and creates users, not administrators.
Access and refresh tokens belong to the Electron main process and are stored
encrypted with Electron safeStorage in `auth-session.bin` in the app's user-data
directory. React receives only authentication status, role, and API results,
never tokens. Protected requests include the access token; an expired access
token is refreshed and the request is retried once. Concurrent refreshes across
windows share one main-process operation.

After updating from localStorage token handling, sign in again. Each renderer
removes the old token keys without migrating them. Encryption, saved-session,
network, and refresh failures are reported; there is no plaintext fallback.
Logout clears the encrypted local session and attempts server-side revocation,
even when the backend is unavailable. The logout transition opens one standalone
login window and destroys every previous application window, including menu
and receipt windows. Unsaved form entries are discarded without unload prompts.

Login rate-limit responses display the server message and disable login for the
`Retry-After` duration. Failed account creation, backup, and restore operations
display errors; a failed backup never creates a ZIP download.

The JWT `role` claim controls the Backup/Restore menu and screen. Missing roles
are treated as `user`; sign in again or refresh to receive the new claim in an
older session. Refresh updates role-based UI across open windows. These checks
are for presentation only: the backend checks the current database role for
every backup/restore operation. A demoted user can still see a stale admin menu
until refresh, but the backend rejects the operation with `403`.

## Electron isolation

All application windows disable Node integration and enable context isolation
and sandboxing. `electron/preload.cjs` exposes specific window, API request,
authentication-state, restore-dialog, and logout actions through `window.showman`.
Renderers cannot access `require`, tokens, or arbitrary Electron IPC channels.
Authentication IPC accepts only the application's main frame. Logout and
authentication-state subscriptions return unsubscribe functions and do not
expose Electron event objects.

Requests target only the configured backend and reject redirects. A session is
tied to the backend selected at login, so switching backends requires signing
out and signing in again. Isolation and encrypted storage do not prevent XSS
from accessing renderer data or calling permitted app actions.

## Requirements

- Node.js and npm.
- The Showman backend API must be running and reachable by the desktop app.

### Backend URL

The API URLs are declared in `electron/apiConfig.js` and re-exported by `src/utils/Data/BaseURL.js`. `sendRequest` in `src/utils/Helpers/HelpersMethod.js` currently defaults to the test URL, `http://localhost:4000`, because its `test` argument defaults to `true`. To use the deployed backend, change that default to `false` (or explicitly pass `false` for requests). Ensure the selected API is available before signing in.

## Install dependencies

```sh
npm install
```

## Run in development

Start the Vite development server and Electron together:

```sh
npm run dev
```

The app waits for Vite at `http://localhost:5173` before opening Electron.

For frontend-only development, run `npm run dev:vite`. To open Electron separately, start Vite first and then run `npm run electron`.

## Build the desktop app

```sh
npm run build
```

This runs the Vite production build and then packages the application with Electron Builder. The package configuration currently targets a Windows NSIS installer. Output is written to `release`; the installer allows choosing an installation directory and creates desktop and Start Menu shortcuts.

## Project structure

- `src/pages/` contains the login, dashboard, customer, employee, job measurement, pricing, printing, and backup/restore screens.
- `src/components/` contains reusable interface components and dashboard/job form elements.
- `src/utils/` contains API request helpers, API URLs, initial form values, and validation.
- `electron/main.js` manages the application windows and renderer-to-main-process IPC.
- `electron/authService.js` owns encrypted sessions and authenticated backend requests.
- `electron/preload.cjs` exposes the restricted renderer bridge.
- `electron/component.js` defines the application and print-window menus.
- `vite.config.js` configures the React and Tailwind CSS Vite plugins.

## Lint

```sh
npm run lint
```

## Authentication checks

```sh
node --experimental-vm-modules --test tests/authService.test.cjs tests/windowLifecycle.test.cjs
```

These checks use isolated temporary encrypted-session files and mocked backend
responses, not live accounts or databases. They cover persistence, refresh
concurrency, logout, backend binding, storage failures, and the preload contract.
Window-lifecycle checks exercise the actual Electron entry point with mocked
windows, including multi-window logout, repeated notifications, and delayed
dashboard/receipt messages. The VM flag enables isolated ESM module mocks.

## Notes

- Customer, employee, job, pricing, login, and backup data operations use the backend API; the desktop app is not a standalone local database.
- Backup downloads a ZIP file containing `data.json`. Restore opens a file picker and sends the selected path to the backend restore endpoint. Canceling the picker sends no request. The selected file must exist on the backend machine; a local Electron path cannot restore a file on a remote Vercel server.
- Salary and Payment menu entries are currently disabled in the application menu.

## React + Vite template

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

### Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
