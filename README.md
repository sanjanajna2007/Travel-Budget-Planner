# Travel Budget Planner (Full Stack)

- **Frontend:** HTML, CSS, JavaScript (in `public/`)
- **Backend:** Node.js + Express REST API (`server.js`)
- **Database:** JSON file (`data/db.json`, created automatically)

## Run in VS Code
1. Install Node.js (https://nodejs.org) if you don't have it.
2. Open this folder in VS Code, then open the terminal (Ctrl + `).
3. Run:
   ```
   npm install
   npm start
   ```
4. Open http://localhost:3000 in your browser.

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
