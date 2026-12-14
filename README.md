# Travel Budget Planner (Full Stack)

- **Frontend:** HTML, CSS, JavaScript (in `public/`)
- **Backend:** Node.js + Express REST API (`server.js`)
- **Database:** JSON file (`data/db.json`, created automatically)
- **Authentication:** Server-side sessions with HTTP-only cookies; passwords are salted and hashed with Node.js `scrypt`.

## Run in VS Code
1. Install Node.js (https://nodejs.org) if you don't have it.
2. Open this folder in VS Code, then open the terminal (Ctrl + `).
3. Run:
   ```
   npm install
   npm start
   ```
4. Open http://localhost:3000 in your browser.
5. Create an account on the registration page, then log in to your private planner.

Run the authentication and data-isolation tests with:
   ```
   npm test
   ```

### Accounts and stored data

- Each account has its own trip, category plan and expenses. Planner APIs and CSV export require a valid session.
- Session identifiers are random, stored as hashes on the server, and revoked on logout. The login page's “Remember me” option extends the session to 30 days; otherwise it lasts 12 hours.
- Passwords are never stored as plain text. Password recovery is not available, so no password-reset link is shown.
- If `data/db.json` already contains the older shared planner data, the first account registered after upgrading receives that data; later accounts start with a fresh planner.
- In production, serve the app over HTTPS so browsers enforce the secure session cookie. The JSON-file database is intended for a single app process and should be replaced with a transactional database before running multiple server instances.

## API
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /api/data | Get trip, plan and expenses with balances |
| PUT | /api/trip | Update trip details |
| PUT | /api/plan | Update planned amount per category |
| POST | /api/expenses | Add an expense |
| PUT | /api/expenses/:id | Edit an expense |
| DELETE | /api/expenses/:id | Delete an expense |
| DELETE | /api/reset | Clear all data |
| GET | /api/summary | Total spent, remaining, category totals and balances |
| GET | /api/export | Download expenses as CSV |
