SHARED ONLINE LEADERBOARD SETUP

The game files remain a static GitHub Pages site. Only leaderboard rows (name,
score, reached stage, timestamp) are sent to Supabase. Gameplay and game assets
stay in the browser. Until Supabase is configured, the board continues using
this browser's local storage.

1. Create a Supabase project.
2. In Supabase SQL Editor, run leaderboard-setup.sql.
3. In Supabase Project Settings / API (or Connect), copy the Project URL and the
   publishable key. Older projects may call the browser-safe key the anon key.
   Never put a secret or service-role key in the game.
4. In sketch.js, set ONLINE_LEADERBOARD.projectUrl and
   ONLINE_LEADERBOARD.publishableKey to those values.
5. Publish the updated static files to GitHub Pages. The same Supabase project
   URL and key must be used by every copy of the game that should share scores.

The browser-safe key is public by design; the table's Row Level Security rules
limit it to reading scores and inserting valid-looking score rows. A public
client cannot prove that a submitted score was earned legitimately, so a player
could still forge a score with developer tools. Do not put a Supabase secret key
in sketch.js.
