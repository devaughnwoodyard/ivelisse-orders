# Ivelisse Orders tests

About 500 checks of the guest order form, status page, staff board, event setup, database rules and texting code.
They run against a **private local copy** of the database (the Firebase emulator) in real browser engines
(Chrome, and Safari's engine for iPhone/iPad). They never touch the live site, live orders, or Twilio.

| Suite | What it covers |
|---|---|
| `client` | Order form and status page, phones down to 320 px, closing/sold-out mid-order, no signal |
| `staff` | PIN sign-in, the board, two iPads, Clear board + Undo, offline moves, drag and drop |
| `calm` | New orders update the board, order form and status page in place (no rebuild, scroll kept); see-through photos save on white |
| `admin` | Event setup: access, new/copied events, menu builder, colors, QR, export, reuse |
| `recheck` | Extra setup and copy checks |
| `rules` | The database rules, as an outsider, PIN staff and a manager |
| `fn` | The three texts (placed, ready, thank-you) with a fake Twilio |
| `signal` | Weak signal: slow, lossy, dead air (connected but nothing gets through), offline, flapping |
| `load` | 5 and 20 orders in the same second, 3 iPads at once, two people on the same card |
| `multi` | Several events at once, Steph hopping between boards, two tabs, setup beside a board |
| `del` | Deleting an event |
| `eventfix` | After Principal: an order saved on the server but refused on the phone's re-send isn't shown as failed (even reopened on weak signal); same name + item twice is asked first; a closed event still says so |
| `newver` | A version published while the app is open: "Update Available" pop-up on staff/setup screens only, Later, Update |
| `update` | A new version reaches the home-screen app |
| `bench` | Launch timing on a weak connection (not pass/fail; run on its own) |

## Run on a Mac

Needs Node 20+ and Java 11+ (`brew install openjdk` if `java -version` fails).

```
cd tests
npm install
npx playwright install chromium webkit
npm test            # quick set, about 15 minutes
npm run test:full   # everything on both engines, about an hour
```

Some suites: `SUITES="client staff" npm run suites` (add `--webkit` inside the quotes for the Safari engine).

The tests copy `../firestore.rules` in before starting, so they always test the rules you are about to deploy.

Test data is in `fixtures.json`: the menu, item photos and two event setups, with event logos replaced by placeholders.
The test manager account is `manager@example.com`, and every test event's PIN is `4321`.

GitHub runs the quick set after every push (see `.github/workflows/tests.yml`) and the full set when started by hand
from the Actions tab. A red check means a change broke something; the run's log lists which checks failed.
