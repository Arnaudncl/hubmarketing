# Multi-OS Desktop + Sage Connector

## Goal

- Run the same desktop app on Windows, macOS, and Linux.
- Keep Sage SQL Server access on a Windows machine only.

## Topology

1. `Desktop client` (Windows/macOS/Linux)
2. `Local desktop backend` (embedded with the app)
3. `Sage connector backend` (Windows near SQL Server/Sage)

Desktop backend calls:
- PrestaShop directly
- Sage through the Windows connector (`SAGE_CONNECTOR_URL`)

## Desktop backend env

```env
SAGE_CONNECTOR_URL=http://<windows-connector-host>:4000
SAGE_CONNECTOR_API_KEY=<shared-secret>
```

## Windows connector env

```env
SAGE_CONNECTOR_EXPECTED_KEY=<shared-secret>
# Keep local Sage SQL settings on this machine:
SAGE_CONNECTION_STRING=Driver={SQL Server};Server=SRV-SAGE\SAGE;Database=House;Trusted_Connection=Yes;
```

## Build commands

- `npm run desktop:pack:win`
- `npm run desktop:pack:mac`
- `npm run desktop:pack:linux`
- `npm run desktop:pack` (all targets)

## Notes

- On macOS, distribution requires Apple signing/notarization.
- Without `SAGE_CONNECTOR_URL`, Sage is queried locally through SQL (Windows-oriented mode).
