# Voxa — LG Input Hook setup (Magic Remote mic button)

Voxa does **not** bind the Magic Remote mic button itself. The button is owned
by **LG Input Hook** (`org.webosbrew.inputhook`), a webOS homebrew service that
lets you remap remote keys to arbitrary Luna/SSAP actions. This document walks
through discovering your mic button's ID and wiring it to launch
`com.vincedql.voxa`.

## Prerequisites

- Rooted LG webOS TV with LG Input Hook installed (`org.webosbrew.inputhook`).
- SSH access to the TV (Entware recommended).
- Voxa installed (`com.vincedql.voxa`) and the mic button free (not already
  bound to another voice service).

## Step 1 — Discover the mic button's ID

LG Input Hook logs every remote key press to the system log. You need to find
the ID that fires when you press the mic button.

On the TV, over SSH:

```sh
# Tail the webOS log while pressing the mic button
journalctl -f | grep -i inputhook
```

Or, if Input Hook writes its own log file:

```sh
tail -f /var/log/inputhook.log
```

Press the Magic Remote mic button once. You should see a line like:

```
inputhook: key=0x1a0 name=MIC_BUTTON id=42 action=...
```

The exact field names vary by Input Hook version. Look for the numeric ID
associated with the mic press — common candidates are `0x1a0`, `0x190`, or a
small integer like `42`. Record it; you'll use it in the remap config.

### If the log is too noisy

Filter by time:

```sh
journalctl --since "5 minutes ago" | grep -i "mic\|inputhook\|key"
```

Press the mic button right after starting the tail, so the matching line is
the most recent one.

## Step 2 — Find Input Hook's config location

Input Hook reads its remap rules from a JSON config. Common locations:

```
/var/lib/org.webosbrew.inputhook/config.json
/media/developer/apps/usr/palm/services/org.webosbrew.inputhook/config.json
/appdata/org.webosbrew.inputhook/config.json
```

Locate it:

```sh
find / -name "*.json" -path "*inputhook*" 2>/dev/null
```

Back it up before editing:

```sh
cp /path/to/config.json /path/to/config.json.bak
```

## Step 3 — Add the Voxa launch remap

Add an entry mapping your mic button ID to a Luna `launch` call for
`com.vincedql.voxa`. Example config entry (shape depends on Input Hook
version):

```json
{
  "remaps": [
    {
      "id": 42,
      "name": "MIC_BUTTON",
      "action": {
        "type": "luna",
        "service": "luna://com.palm.applicationManager/launch",
        "params": { "id": "com.vincedql.voxa", "params": {} }
      }
    }
  ]
}
```

Some Input Hook builds use a raw `Execute` action string instead:

```json
{
  "id": 42,
  "execute": "luna-send -n 1 luna://com.palm.applicationManager/launch '{\"id\":\"com.vincedql.voxa\",\"params\":{}}'"
}
```

Match whatever schema your installed Input Hook expects — check its README or
an existing remap entry in the config.

## Step 4 — Restart Input Hook

```sh
systemctl restart org.webosbrew.inputhook
# or on older webOS:
luna-send -n 1 luna://org.webosbrew.inputhook/restart '{}'
```

## Step 5 — Test

Press the mic button on the Magic Remote. The Voxa orb overlay should fade in
(under 200 ms) and begin listening. If nothing happens:

1. Re-check the log while pressing the mic — confirm the same ID is still
   firing.
2. Confirm the remap entry ID matches exactly (numbers vs. hex strings).
3. Restart Input Hook and the TV if the service cached the old config.

## Reverting

Remove the remap entry from `config.json`, restart Input Hook, and restore the
backup if you made one:

```sh
cp /path/to/config.json.bak /path/to/config.json
systemctl restart org.webosbrew.inputhook
```
