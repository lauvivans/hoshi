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

## How it works

The app is a static page (plain HTML, CSS and JavaScript, built with Vite). There is
no server of its own: the browser talks to [Supabase](https://supabase.com), which
provides the PostgreSQL database, the API and the login.

- **Access rules live in the database**, in `supabase/migrations`. The key in the
  browser is public, so these rules are what protects the data. A change there needs
  a test in `test/api.test.js`.
- **People sign up with a username and a password.** Supabase Auth needs an email, so
  the app builds an internal address from the username. No email is sent, so there is
  no password recovery: a project admin has to set a new password.

## Running locally

Requires Node 24+ and Docker.

```sh
npm install
npm run db                          # starts Supabase in Docker and applies the migrations
npm run -s db:env > .env.local      # saves the local address and keys
npm run dev                         # http://localhost:3000
```

`npm test` runs against that local database and removes the users it creates.
`npx supabase stop` turns it off.

To use a hosted project instead of Docker, copy `.env.example` to `.env.local` and
fill in the two values. The tests refuse to run against a hosted project.

## Setting up a hosted project

1. Create a Supabase project with the Data API on and "Grant API access to new tables
   automatically" off.
2. In Authentication, under the Email provider, turn "Confirm email" off and set the
   minimum password length to 8.
3. Apply the migrations: `npx supabase login`, `npx supabase link` and
   `npx supabase db push --remote`.

## License

[MIT](LICENSE)
