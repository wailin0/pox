# Device Management

## 1. Identity

| Identifier | Made by | Purpose |
|---|---|---|
| `installationId` | device (UUIDv7) | Names this install; makes registration retry-safe |
| Key pair (ECDSA P-256) | device, WebCrypto, private key **non-extractable**, stored in IndexedDB | Proves device identity |
| `deviceId` | server | Reference in all records |
| `deviceCode` (for example `D02`) | server | Human readable; used in receipt numbers; never reused in a branch |

Browser fingerprinting is not used. A non-extractable key cannot be copied out by script, but code running in the page can ask it to sign, and a copy of the whole browser profile includes it.

## 2. Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Registered: register online
  Registered --> Bootstrapping
  Bootstrapping --> Ready: verified
  Ready --> Revoked: owner revokes
  Ready --> Replaced: replacement
  Revoked --> Ready: owner restores
  Replaced --> [*]
  Revoked --> [*]
```

Server `status` is `ACTIVE`, `REVOKED` or `REPLACED`. Bootstrap progress is `device_sync_states.bootstrap_status`. Every change appends to `device_authorizations`.

Registration and bootstrap: OFFLINE_ARCHITECTURE.md §4. A device token is obtained by signing a server challenge. No user refresh token is kept on POS devices, so sync continues while staff are only PIN-unlocked.

## 3. Limits

`devices.max` from the plan is checked at registration and restore against `ACTIVE` devices with `access_mode = FULL` (`402 DEVICE_LIMIT_REACHED`). A replacement passes `replacesDeviceId`, so a one-device plan can always replace a lost device. Limits are never enforced by the device itself. A downgrade does not revoke devices; see SUBSCRIPTION_AND_PRICING.md §5.

## 4. Activity and history

Heartbeat every 15 minutes while online stores app version, pending and rejected counts, storage use and clock offset. The owner's device list shows last activity, last successful push and pull, and unsent work. Alerts: unsent work older than 24 h; storage above 85%.

## 5. Revocation

1. Owner revokes with a reason. New device tokens are refused at once. Existing tokens are checked against device status on every sync call, so revocation is immediate **online**.
2. The device learns of it only when it next connects. **Offline, it keeps working.** This cannot be prevented.
3. On contact it receives `403 DEVICE_REVOKED`, requests a `QUARANTINE` challenge, uploads every unacknowledged operation (API §9.2), then locks. It offers backup export. Rows stay on the device.
4. A holder of `sync.quarantine.decide` (the owner by default) applies or discards them (SECURITY §6.1).
5. Local data is erased only after the upload is confirmed or the owner confirms loss. A thief who keeps the device offline keeps the cached data.
6. Restore is refused while rows are pending. A restored device that resends a discarded operation gets `OPERATION_DISCARDED`.

For a lost device also: change PINs of staff who used it, and review its recent operations.

## 6. Replacement, reinstall, reset

| Case | Procedure | Unsynced data |
|---|---|---|
| Planned replacement | Sync old device to zero pending → register new with `replacesDeviceId` | None lost |
| Lost or broken | Register new with `replacesDeviceId`. If theft is suspected, **revoke first**; it stays `REVOKED` after replacement, so anything it sends or any backup of it is reviewed | Lost unless a backup export exists |
| Browser data cleared or reinstall | New `installationId` and key → new `deviceId` and `deviceCode`, passing `replacesDeviceId`. The owner's list shows the old device's last reported `pendingCount`, which is what was at risk | As above |
| Restore from backup file | Owner signs in, imports, uploads to `/sync/recovery` | Recovered |
| In-app reset | Refused while unsynced, unless exported and confirmed | Protected |
| Change branch | Sync to zero pending, close cash session, re-register | None lost |
| Cloned browser profile | Server detects `DEVICE_SEQUENCE_CONFLICT`; re-register the clone | Export and recover |

The old `deviceId` stays in history. A new device code guarantees that receipt numbers do not repeat.

## 7. Shared-device guidance for shops

Use a dedicated browser profile, install the PWA, enable the operating system screen lock and disk encryption, do not use private browsing (the app detects what it can and refuses to bootstrap if persistent writes fail), and keep the device powered through a UPS or battery where possible.

## 8. Server restore

A restore can lose recent registrations and revocations. Re-apply revocations recorded after the restore point (from off-site audit logs) before starting the API. A device unknown after restore registers again and submits its export with `allowUnknownOrigin`.
