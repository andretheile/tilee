# Between servers

How two Tilee servers share a tile: what a server is to another one, how every message is signed, who may take part, and what a person confirms. This page is the protocol. Another program that follows it can take part, and a change to what is said here is a new version of it.

The part that knows all of this is the crate `crates/servers`. The hub sends and receives for it and asks it everything else.

## What it is for

Andi has an account at `tilee.app`. Mira runs a Tilee of her own at `mira.example`. Andi shares the tile Budget with `mira@mira.example`, Mira takes it, and it stands on her board like any tile that is shared with her. It is Andi's tile: his server decides at every read whether Mira's may have it, and Mira can only look.

A server takes part only when its operator sets `SERVERS=on`. Without it, none of the addresses below exists. How to run one that takes part is in [Running a server](../docker/README.md#sharing-with-other-servers).

## Names

- A **server** is called by the host of its address in lower-case ASCII, with its port when that is not 443: `tilee.app`, `home.example:8443`. Never an IP address.
- A **person** on another server is `mira@mira.example`, a **tile** there `@mira@mira.example/plans` ([`crates/rules/src/addresses.rs`](../crates/rules/src/addresses.rs)).
- An **account's id** is what its server calls it to others, for as long as it stands. A share belongs to the server and the id, not to the handle, so that whoever gets a handle later gets nothing with it. An id is no secret, and knowing one is no right. Another server takes it as it is: 1 to 40 letters, digits, `-` and `_`. A Tilee server makes it from the account's number with a key of its own ([`crates/servers/src/accounts.rs`](../crates/servers/src/accounts.rs)), and tells the number itself to nobody.

## Keys

A server has one Ed25519 key, made at its first start with `SERVERS=on` and kept in `server-key` in the hub's data folder, readable by the hub alone. Whoever has it can speak as this server, so it belongs in every backup and in nothing else.

A key is named by its id: the first 16 bytes of the SHA-256 of its 32 public bytes, in base64url without padding (22 characters).

### The card

`GET https://<server>/.well-known/tilee-server` answers with the server's card:

```json
{
  "server": "mira.example",
  "speaks": [1],
  "key": "<public key, base64url>",
  "before": [{ "key": "<the key before it>", "signature": "<that key's signature under this one>" }],
  "build": { "release": "v0.6.0", "image": "sha256:…" }
}
```

The answer is signed with `key`, as every answer is ([below](#answers)). `before` is empty until the server changes its key, newest first, ten at most. `build` is `"changed"` for a changed Tilee, and is missing where the server cannot tell what it runs ([Who may take part](#who-may-take-part)).

A server fetches a card over https at a public address only, follows no redirect, and takes 64 KB at most. It reads the card anew when the one it has is a day old or the server did not answer as itself the last time, before it says or believes anything more, and whenever somebody is about to share with a person there.

### Which key belongs to a server

The first card a server sees of another one is believed because the certificate of its https address vouches for it. **From then on the key is kept, and the name alone proves nothing any more.** A name can pass to somebody else: a domain runs out, a home server's dynamic address goes to the next customer. When a card shows another key than the one kept, it is taken only if the kept key stands in `before` and every signature from there to the new key holds. Otherwise the server is in doubt: nothing is exchanged with it until an administrator has asked its operator and says `hub admin servers trust <server>`, or until it shows the kept key again. What is shared stays as it is meanwhile, and nothing of it goes there.

A key signs its successor over the line `tilee server key 1`, the server's name and the successor's public key in base64url, joined by line feeds.

## Messages

Everything two servers say to each other after the card is a `POST` to `/api/servers/inbox` with a body of JSON. The server that has something to say sends it; the answer comes back in the same request.

Requests and answers are signed with [HTTP Message Signatures (RFC 9421)](https://www.rfc-editor.org/rfc/rfc9421.html), in one fixed form. A server refuses any other, also one that the standard allows, so that there is nothing to negotiate and nothing that two programs could read differently.

### Requests

```http
POST /api/servers/inbox HTTP/1.1
Host: mira.example
Content-Type: application/json
Content-Digest: sha-256=:<base64>:
Signature-Input: tilee=("@method" "@authority" "@path" "content-digest");created=1798060000;nonce="<22 characters>";keyid="tilee.app#<key id>";alg="ed25519";tag="tilee-servers-1"
Signature: tilee=:<base64>:
```

What is signed says to whom the message goes (`@authority` is the name of the server it is meant for, whatever the proxies in between made of it), what is in it (`content-digest`), when it was made and that it is this one (`nonce`, 16 random bytes in base64url).

The receiver goes through these in order, and looks into the body only after the last one:

1. The headers have exactly this form, and the digest is that of the body.
2. `created` is at most five minutes from its own clock, and not before it started.
3. It knows the server that `keyid` names, by the key with that id. If not, it fetches that server's card: once in five minutes for each server, and 30 cards a minute in all.
4. The signature holds, made for its own name.
5. That server [may take part](#who-may-take-part).
6. It has not seen the nonce from that server before.
7. That server has not said too much in the last minute.

### Answers

An answer has the same three headers. Its signature covers the status, the digest of its body and the signature of the request, so that it answers this request and no other:

```http
Signature-Input: tilee=("@status" "content-digest" "signature";req;key="tilee");created=1798060001;keyid="mira.example#<key id>";alg="ed25519";tag="tilee-servers-1"
```

The card answers a request without a signature, so its signature covers `"@status" "content-digest"`.

**An answer that is not signed by the kept key says nothing**, not even that a share has ended: a proxy's error page, a parked domain or a stranger at the same address must not take a tile from a board. The sender tries again later.

A refusal is `{ "refused": "<code>" }`:

| Status | Code | Meaning, and what the sender does |
|---|---|---|
| 400 | `not_understood` | Not a message of this version. It is not sent again |
| 401 | `not_signed` | One of the first six checks failed. Tried again later, with a new signature. When it was the first check, the answer is not signed: there is nothing it could be bound to |
| 403 | `not_welcome` | The server may not take part here (the fifth check). A share that was offered ends |
| 404 | `gone` | No such share between these two servers. Whoever asked ends it |
| 409 | `not_now` | The share is there but cannot be read at the moment, for example because the owner's account is suspended. The other side shows nothing of it until it can |
| 429 | `slow_down` | Too much in the last minute, or too many offers in the last hour. Tried again later |

**Trying again.** A message that was not answered, or not by a signed answer, is sent again after 10 seconds, then 1, 5 and 30 minutes, then 2, 6 and 12 hours, and from there every 12 hours. A server that speaks up itself is answered at once. While somebody looks at a tile, its owner's server is asked again every minute.

### What is said

| `say` | From, to | With it | Answer |
|---|---|---|---|
| `offer` | the owner's server, to the other | `share`, `to` (a handle), `from` (a person), `tile` (its name and titles), `may` (`look`) | `{}`, also when nobody has that handle or too many offers wait for them |
| `accept` | the other, to the owner's | `share`, `person` | `{}` |
| `read` | the other, to the owner's | `share`, `have` (the versions of the page and of the data it holds) | the tile as it is now, with its page and its data where the other server has other versions |
| `changed` | the owner's, to the other | `share` | `{}` |
| `end` | either | `share`, `why`: `stopped` by the owner's side, `declined` or `left` by the other | `{}`, also for a share it does not know |

`share` is the share's id: 16 random bytes in base64url, made by the owner's server. It is not a secret either. What counts is which server signs.

An offer, and what is answered to a `read` by a server that holds nothing yet:

```json
{
  "say": "offer",
  "share": "q83vEjRWeJCrze8SNFZ4kA",
  "to": "mira",
  "from": { "id": "r5Yk0vQ2mZt8cXw1LhNf7g", "handle": "andi", "name": "Andi" },
  "tile": { "name": "budget", "title": "Budget", "de": { "title": "Haushalt" } },
  "may": "look"
}
```

```json
{
  "from": { "id": "r5Yk0vQ2mZt8cXw1LhNf7g", "handle": "andi", "name": "Andi" },
  "manifest": { "title": "Budget", "de": { "title": "Haushalt" } },
  "page": { "version": "3f2a…", "html": "<!doctype html>…" },
  "data": { "version": "9c1b…", "at": "2026-12-24T10:12:00.000Z", "value": { "rows": [] } }
}
```

A message and an answer have 5 MB at most. A server passes over fields that it does not know. What people wrote, names and titles, is cut to one line without invisible characters by the server that shows it.

**Contents go out only as the answer to a signed `read`**, never by themselves, so that they cannot reach whoever has the other server's address today. `changed` says that there is something new and not what. It is sent once and then not again until the other server has read, so a tile that nobody looks at costs one short message. The other server reads when somebody looks at the tile and its copy is out of date or older than a minute.

**A copy stands for the tile while its owner's server is away**, for seven days after it was last read. After that the tile says that it is not here at the moment, until its server answers again.

## The life of a share

```mermaid
stateDiagram-v2
    [*] --> offered: the owner confirms
    offered --> accepted: the other person takes it
    offered --> ended: declined, withdrawn, or 14 days
    accepted --> ended: the owner stops, the other person leaves, the tile or an account goes
```

An ended share never comes back. Sharing the tile again is a new one. The side that ended it tells the other for 30 days, until it is heard.

**What the owner confirms.** Sharing with another server takes two steps, after the way a bank confirms a payment:

1. The owner's own server says what would be shared: this tile, with this person on this server, to look at, and what it knows of that server. It keeps this for five minutes under a code that works once, in this session.
2. The owner confirms, and the page sends the code and nothing else. What was shown is what is shared. If the tile's title or what is known of the server has changed meanwhile, the code is void and the owner sees the new version first.

Both people decide on their own server and never on the other one. Only a person with a session can do either; no agent, script or app reaches these paths.

**What the other person decides.** An offer changes nothing on their board. It waits under "Shared with you" and in their notices until they take or decline it.

**Taking back.** The owner stops, and from that moment their server answers `gone`. It also says `end`, and the other server deletes its copy. A server that is switched off learns it when it comes back.

**A record on both sides.** Each server keeps for its own person what was shared with whom, from when to when, and who ended it, for a year after it ended. When an account is deleted, its record goes with it.

## What a share across servers cannot promise

- **Whoever runs the other server can read what is shared with a person there**, as the operator of any server can read what is on it. The page says so before the owner confirms.
- **Taking back works from now on.** What the other server has shown before, somebody may have kept, and a changed server may keep its copy. It gets nothing new.
- **A server says itself which of its people asks.** The owner's server knows for certain which server reads, not who sits in front of it.
- **The other server learns** the tile's title, the owner's handle, name and id with the offer, before it is taken.

## Who may take part

The rule is open so that everyone can read what they are held to. It is one function, `standing` in [`crates/servers/src/standing.rs`](../crates/servers/src/standing.rs):

| The card says | The server is | |
|---|---|---|
| a release and the digest of its image, and both stand in the [list of official releases](https://github.com/andretheile/tilee/releases) | **official** | may take part |
| nothing, or a release that is not in the list or older than a year | **unproven** | may take part, is marked so wherever its name stands, and may say and offer less |
| that it was changed | **changed** | may not |

A changed Tilee works for its own people without limits. Its changes come into the network through a pull request.

**Official means that the server says so.** A changed server can send the digest of an official one, and no checksum can prevent that. So nothing depends on the mark but how much a server may say. What protects people is that a server only ever gets what was shared with one of its own people.

| At most | official | unproven |
|---|---|---|
| messages in a minute | 600 | 120 |
| offers in an hour | 100 | 20 |
| offers from it that wait for one person | 5 | 3 |

Whatever a server is: from all servers with which nothing is shared, 600 messages a minute are heard together, 20 offers at most wait for one person, and one tile goes to 50 people on other servers at most. An offer over the limit for one person is answered like any other and kept nowhere.

An administrator can shut any server out: `hub admin servers block <server>`. That ends every share with it.

## Limits of this version

- One tile, one person, only to look. No changing across servers, no lists, no whole boards.
- A tile with a page of its own. No embedded page, no site, no tile Memory.
- The tile's page and its data travel. Its pictures from the workspace, its queries, its people and its questions do not.
- Both servers need an https address that the other one can reach. A server behind a home router without one can neither offer nor receive.
