# Local Composable Gates v2 Receipts

This directory holds PR-keyed local gate receipts evaluated by the `gates (Composable Gates v2)` CI job (`sibylline-labs/gates-action@v2`, `gates.yaml`).

## Workflow (Zero-SaaS v2)

Pull requests that touch any path listed under the `auth` rule in `gates.yaml` must supply passing, non-skippable `audit-surfaces` and `adversarial-review` receipts keyed to the GitHub pull request number:

- **File path:** `.gates/receipts/PR-<n>.json` (where `<n>` is the pull request number)
- **Policy:** the `gates.yaml` on the base branch judges the pull request, and a change that widens it, or edits the class list it declares, fails
- **Issue key:** `"issue": "PR-<n>"` (never a private tracker key)
- **Format:** a `gate-receipt@v2` or `gate-receipt@v3` JSON object, array of receipt objects, or `gates-contract/v1` receipt listing envelope
- **Cryptographic verification:** `gate-receipt@v3` receipts carrying a `mandate` (`MandateStamp`) are verified offline with WebCrypto ES256 against the committed public JWKS at `.gates/jwks.json` (sourced from `https://api.sibylline.group/.well-known/jwks.json`; public keys only, zero CI secrets)

## Local Verification

Run the Composable Gates v2 evaluator locally against a pull request number and changed file (with `gates` from `sibylline-labs/gates-action` on `PATH`):

```bash
gates eval \
  --policy gates.yaml \
  --issue PR-999 \
  --receipts .gates/receipts \
  --file plugins/gate/unlock.ts
```

When no matching receipts exist for `PR-<n>`, `gates eval` fails closed with `receipt_missing`.
