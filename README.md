# Hoshi

A wishlist app for friends and family.

The name plays on two Japanese words: 星 (_hoshi_), star, and 欲しい (_hoshii_),
"I want". The look comes from Tanabata, the star festival, when people write wishes
on strips of paper and hang them on bamboo. The character is described in
[docs/hoshi.md](docs/hoshi.md).

Each person keeps a wishlist and can reserve gifts from other people's lists.
Owners never see that an item was reserved.

Lists are only visible between connected people. To connect, one person creates
an invite link (valid for 7 days, reusable) and the other accepts it.

Prototype built with Node, Express, PostgreSQL and plain HTML/CSS/JS.

## Running

Requires Node 24+ and Docker.

```sh
npm install
npm run db     # starts PostgreSQL on port 5433
npm run seed   # optional: demo users ana, bia and caio (password: presente123)
               # caio is connected to both; ana and bia are not
npm run dev    # http://localhost:3000
```

`npm test` needs the database running. It removes the users it creates.

To use another database or port, copy `.env.example` to `.env`.

## License

[MIT](LICENSE)
