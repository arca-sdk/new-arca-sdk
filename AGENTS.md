# ARCA SDK

## Branches and releases

- Start feature and fix branches from `origin/dev`. Open PRs against `dev`
  and verify the base is still `dev` before merging.
- Only release when explicitly requested. Run **Release to production** from
  `dev`. Never push or merge a PR directly into `main`.

## Terminology

- ARCA, formerly AFIP, is Argentina's tax authority.
- In this project, a "factura" is an invoice and a "remito" is a delivery note. A "nota de crédito" reduces or reverses a charge, while a "nota de débito" increases it.
- A ticket records a sale in the app without issuing an ARCA invoice. The customer may request an invoice later.
