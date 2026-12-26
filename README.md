# Trader web app

For traders: set up strategies, test them, trade on paper, go live, stop.

Made with Vite, React and TypeScript. It needs the `backend` folder running, because all data and every check live there.

## Run it on your computer

Start the backend first. Then:

    npm install
    npm run dev      # http://localhost:5173

To look around with sample data and no backend: `npm run demo`

## Checks and build

    npm test
    npm run build    # result in dist

## Put it on Vercel

1. Put this folder in its own repository, or choose it as the Root Directory in Vercel.
2. Run `npm run set-backend -- https://api.yourfirm.com` with the address of your backend, and commit `vercel.json`.
3. On the backend, add this app's address to `APP_ORIGIN`, and set `LIVE_URL`.


To run all apps on your VPS instead, see the backend's README.

## Folders

- `src` the screens. `sim.ts` holds the live connection to the backend
- `src/brands.json` starting names and colours. The firm can change its own in the client firm admin, Branding
- `src/shared/core` trading rules and types. Used here for backtests, charts and the demo. Real decisions are made in the backend
- `src/shared/ui` design parts

`src/shared` is a copy that also exists in the other web folders, and `core` also in the backend. If you change it here, make the same change there.

Candle charts use TradingView Lightweight Charts (Apache 2.0). Its licence asks for the small attribution mark on the chart, so keep it.
