# What happens on a server, for a monitoring program

A server can give out what happens on it, so that a program of its operator's own can watch over it: draw charts, raise an alarm, notice misuse. Such a program runs beside Tilee and is no part of it. **This page has everything that leaves Tilee this way**, so that people on a server can read what its operator learns.

It is off unless the operator switches it on, and the page's help then says so ("Who can read what").

## What is never in it

- What is in a tile, its title or its name.
- Messages, questions to an assistant and their answers.
- Names, handles, e-mail addresses and network addresses of people.
- Passwords, keys, links and tokens.

There is no kind of field that could hold a text. A field is one of the few words listed below, a number, the name of another server, or an account under a name such as `acc_Yk3nTqVx0bL2aZ9d`. That name is made with a key that only this server has. It is always the same for the same account, so a program can see that ten things happened to one account, and not whose it is. Whoever runs the server can find out, on the server alone: `hub admin event-account acc_…` says the handle, and `hub admin event-account anna` says the name.

## The events

| Event | Its fields | When |
|---|---|---|
| `account.made` | `account`; `how`: `open`, `invitation`, `page` | Somebody made an account, or a person made a page account. With it the person is signed in |
| `account.deleted` | `account` | Everything of an account is deleted |
| `signin.done` | `account`; `how`: `password`, `passkey`, `provider`, `code` | Somebody signed in. `code`: with a new password, after a code or a link |
| `signin.refused` | `account` or `null`; `how`: `password`, `passkey`; `count` | A wrong password, also where it is asked for again, or a passkey that does not fit. `null` when it was for no account |
| `request.limited` | `account` or `null`; `count` | Somebody asked for more than a limit allows. `null` when nobody was signed in |
| `tile.shared` | `account`; `with`: `person`, `list`, `everyone`, `page`, `link` | More people can see a tile of this account. `everyone`: on this server; `page`: on the account's page; `link`: whoever has the link |
| `tile.unshared` | `account`; `with`: `person`, `list`, `everyone`, `page`, `link`, `all` | They no longer can. `all`: the tile is gone from the board |
| `tile.given` | `account`; `server`; `now`: `offered`, `accepted`, `ended` | A tile of this account and somebody on another server |
| `tile.received` | `account`; `server`; `now`: `offered`, `accepted`, `ended` | A tile from another server and this account |
| `server.met` | `server`; `standing`: `official`, `unproven`, `changed` | Another server is known from now on, or stands differently than before ([Between servers](between-servers.md)) |
| `server.doubted` | `server` | Another server shows a key that the one it had does not vouch for |
| `server.refused` | `server` or `null`; `why`: `not_understood`, `not_signed`, `not_welcome`, `gone`, `not_now`, `slow_down`; `count` | A message from another server was refused. `null` when it is not proven who sent it |
| `run.ended` | `account`; `cause`: `chat`, `routine`; `outcome`: `done`, `failed`, `cancelled`; `seconds` | An assistant's or a builder's run ended, and how long it took |
| `library.offered` | `account` | Somebody offered a tile to everyone on this server |
| `events.lost` | `count` | So many events could not be written down, for example because the disk was full |

An event with a `count` is one that anybody can cause as often as they like. It comes once a minute with how often it happened in that minute; when there are very many different ones at once, the rest is counted with `null`.

What an administrator does with `hub admin` on the server itself is not told.

## Switching it on

The events are read where [Prometheus reads the numbers](../docker/README.md#metrics-for-prometheus): on the hub's listener in the internal network `board-metrics`, never at the board's own address. They need a token of their own, and the token for Prometheus does not open them.

```sh
( umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > events-token )
sudo chown 1000 events-token     # the hub's user in its container; skip if `id -u` prints 1000
# .env: COMPOSE_FILE=compose.yaml:compose.proxy.yaml:compose.metrics.yaml:compose.events.yaml
scripts/up --no-build
```

Say in your privacy notice that you do this and why. The names of accounts in the events lead back to people, on your server at least, so what your program keeps is personal data.

**Switching it off**: take `compose.events.yaml` out of `COMPOSE_FILE`, run `scripts/up --no-build`, and delete `events.sqlite` from the hub's data (`docker exec board-hub sh -c 'rm -f /data/events.sqlite*'`), or the last week stays there.

## Reading them

```sh
curl -H "Authorization: Bearer $(cat events-token)" 'http://192.168.241.14:9464/events?after=1798761600000000'
```

```json
{
  "events": [
    { "id": "1798761600000001", "at": "2027-01-01T00:00:00.000Z", "kind": "tile.shared", "account": "acc_Yk3nTqVx0bL2aZ9d", "with": "link" }
  ],
  "next": "1798761600000001",
  "missed": false
}
```

- The events come in the order in which they were written down, at most 1,000 in one answer. Ask again with `after` set to the last answer's `next`, until `events` is empty, and then every few seconds. Without `after` it begins with the oldest one there is.
- Keep `next` together with what you did with the events, in one step if you can. Then a program that was stopped goes on where it was, and misses and repeats nothing.
- `id` only ever grows, also after a restart and after the hub's data came back from an older backup.
- An event is there within about a second. If the hub ends unexpectedly, its last second can be missing.
- The hub keeps events for 7 days and at most 500,000 of them. `missed` is `true` when some that came after yours were removed before you asked.
- Take a kind of event or a field that you do not know as something new, and go on. What is on this page keeps its meaning; when something is added, this page and the hub's release say so.

A request without the token is answered 401 with no body. 400 means that `after` is not a `next`, and 503 that the events cannot be read now: try again.

## Adding one

An event is added in [`crates/events/src/kinds.rs`](../crates/events/src/kinds.rs) and on this page, and a test compares the two. Add one only for something that whoever watches over a server would act on, and with no more about an account than that needs. A field for a text is refused, whatever stands in it.
