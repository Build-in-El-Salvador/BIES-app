# Private BIES member test

The private TestFlight configuration targets `https://staging.buildinelsalvador.com/member-preview/api`. The separate Compose project `bies-member-test` owns its database, server keys, sessions, uploads, relay, and relay access list. Only the API and authenticated relay are exposed on the staging hostname. Members can create BIES events and meetup proposals. Events also shows the Satlantis public calendar. Visitors see the public calendar. Satlantis events open the provider’s ticket chooser. For BIES-issued Lightning tickets, members can pay from Wallet when the host’s payment provider supports settlement verification.

## Access

Email sign-in uses BIES verification codes. Configure the staging sender with `RESEND_API_KEY`. App Review fixed codes stay disabled. Signed-in attendees can register through the hosted event checkout and use Wallet and saved tickets. The authenticated API and relay enforce membership for community features.

The membership reader checks the live Satlantis community 1000093. BIES Community is free. Current Builder (1000084) and Pioneer (1000085) memberships grant access. The server reads every roster page before replacing its snapshot, refreshes every minute, and expires stale decisions after three minutes. Builder and Pioneer access continues for seven days after a verified membership expires, or 30 days for confirmed annual billing. Seven days also applies when the cycle is unavailable. A fresh roster and a matching account are required. Accepted Satlantis creators and co-admins also qualify for ordinary member access. The dedicated roster reader is excluded from organizer-based app access. TestFlight creates a renewal reminder during the seven days before expiry and another during grace, once per matched user and term. Organizer and tester exceptions are exempt from these reminders. Admin → Users shows the provider dates, tier, billing period and access basis. The tester grants and the verified organization account’s member grant are pinned to their BIES public keys in `grants.json`. The organization’s email account also has the database app-admin flag, and its BIES key is in the private staging `ADMIN_PUBKEYS` setting. The Satlantis community owner uses a separately verified provider identity.

In Account (or Settings on the member layout), the organization can open **Satlantis roster sync**. Sign in to BIES with the organizational email or the Nostr identity of the published community owner. The connection requires separate proof from Satlantis. Before syncing, BIES checks the provider account ID and public key against the published Build In El Salvador owner and successfully reads the roster. A Google-created Satlantis account can try the provider’s email code. If Satlantis returns a different identity, connection is refused. Once connected, roster sync continues after signing out of BIES. The organizer session stays in server memory for up to 24 hours, ends on a testing server restart, and can be disconnected in the app. For unattended sync, the dedicated **BIES Membership Sync** account (Satlantis ID 3443293) needs an accepted community admin invitation. The VPS mounts its restricted signing key read-only. Set `SATLANTIS_ROSTER_KEY_FILE=/run/bies-satlantis-roster/reader.key` in the testing service. The server signs in as the dedicated account at startup and renews its own session. It checks the community admin list and reads the entire roster each minute. Removing its admin role in Satlantis stops these reads. Only the one-time setup accepts the dedicated identity’s invitation.

A matching Nostr public key is recognized automatically while the roster is fresh. Email accounts use **Account → Check BIES membership** to prove their Satlantis account once. The app stores only the verified ID link. When the roster is unavailable, a successful individual check can refresh paid access for up to one hour in that server process. Satlantis downgrades, expirations and suspensions affect access on the next refresh. Ticket purchases do not grant membership.

## Build

Run from the repository root with the installed dependencies.

```sh
export VITE_MEMBER_TEST=1
export VITE_API_URL=https://staging.buildinelsalvador.com/member-preview/api
export VITE_NOSTR_RELAY=wss://staging.buildinelsalvador.com/member-preview/relay
npm run build:native
./node_modules/.bin/cap copy ios
```

Archive the App scheme in `ios/App/App.xcworkspace`. Export using the App Store Connect distribution method and `testFlightInternalTestingOnly=true`. Check all automatic internal distribution groups and their testers before uploading a personal test build. The standard release script uploads automatically.

The staging service uses `deploy/member-test/compose.yaml`, a private `.env` with independent `JWT_SECRET` and `ENCRYPTION_SECRET`, and the staging-only nginx include in this directory. For a fresh installation, copy the empty `grants.example.json` to `grants.json` and provision any tester exceptions privately. Preserve the existing file when updating staging. Generate both secrets once and retain them across updates. Run Compose with `-p bies-member-test`. Recreate the staging API when replacing the bind-mounted grants file by rename. The address of the public website is resolved through public DNS inside the API container.

## Direct message notifications

The staging API reads its own APNs credentials from the private staging environment. Configure `APNS_KEY_ID`, `APNS_TEAM_ID`, and `APNS_AUTH_KEY` for the BIES app. Compose selects the production APNs host used by TestFlight and the `com.bies.app` topic. Recreate the staging API after configuring its key and check its APNs startup status. Device registrations belong to the database of the service the phone signed into.

On two iPhones running the updated client, sign into mutually following member accounts. Allow notifications and badges in iPhone Settings. In BIES, open **Settings → Notifications → Direct messages**. With BIES in the background, receive two DMs and check the icon count against the unread total. Tap the alert, read the conversation, and check the badge again. Turn off Direct messages and repeat to verify the alert is muted. The push payload carries a conversation link and omits the private message text.

## Private attachments and audio calls

Voice notes, photos and files use authenticated private storage and Nostr kind 15 messages. Each file is limited to 8 MiB. The staging quota is 128 MiB per member and 512 MiB overall. New encrypted file bodies live in the dedicated `chat-delivery` volume. Exclude this temporary volume from backups and snapshots. Database backups contain message envelopes and attachment references. Pre-upgrade database pages, journals and backups can retain older encrypted bodies until reclaimed or rotated.

An installed phone writes and verifies the encrypted attachment in its account-specific app storage before acknowledging a private message. The last recipient’s acknowledgement removes the relay copy. Browser downloads do not acknowledge for a phone. Open community channels and undelivered private messages have a 30-day pickup window. Existing files get 30 days from upgrade. Expired files stop downloading immediately and a sweep runs at startup and every 15 minutes. Unattached uploads age out after one day. A new device needs a resend once the relay copy is gone. Device backups exclude these files.

The optional `calls` Compose profile runs Coturn under UID 64641. Its private configuration at `/etc/bies-member-test/turn.conf` extends `turn.conf` with the host's public IPv4 address for both listeners and a generated `static-auth-secret`. The staging API reads the matching `BIES_TURN_SECRET` and comma-separated `BIES_TURN_URLS` from its private environment. Set `BIES_STUN_URLS` to the staging STUN endpoint. The API issues short-lived credentials to signed-in members. The TURN container needs TCP/UDP 3478 and UDP 62000–62031. Install `turn.nft` as a late include in this host’s nftables configuration before starting the service. It confines local UDP destinations for the relay UID to the allocation range.

For a locked iPhone, configure the BIES APNs key with access to the `com.bies.app.voip` topic. PushKit registers a separate token for the signed-in session. Test the incoming system call screen and answering with the app backgrounded on two physical iPhones.

## Private groups and inbox actions

In Messages, swipe a conversation right for its read and pin controls, or left for More and Archive. Holding a conversation opens its menu. Holding a message bubble opens its copy and unread actions. The filter pills include favourites, archived conversations and hidden conversations. A member’s organisation choices are saved on that device. A manual unread marker is a personal reminder. Reading received messages also clears the corresponding server notifications.

Under **Groups → New group**, select up to 11 mutual friends. Invitees can review the roster, join or decline. Only joined members receive an encrypted copy of each new message. The name and roster are visible to the BIES service. The same personal-signer and hosted-key rules apply as in direct messages. Membership is fixed to this invitation list. A member can leave and stop future delivery.

## Phone checks

1. Open Events signed out. Open an event and its Satlantis ticket page.
2. Open Wallet and sign in with the granted Nostr account. Under Tickets, save and reopen a real Satlantis confirmation link. Bitcoin opens the signed-in account’s Satlantis development wallet automatically. An external Nostr signer may request approval. Check the balance and create an unpaid Lightning invoice under Receive.
3. Open Community from Home. Long-press a category heading or channel name to open its own menu. Members can mark activity as read, mute categories or channels, and set in-app activity alerts on this device. Channels also have personal favorites, pinning, and links for other members. Admins can edit the selected category or create a channel in it, and edit or duplicate a selected channel. Select **Organize channels** to create categories and channels or drag a category by its handle to move it with its channels. Channel handles move channels within or between categories. Tapping a handle lets you choose a destination by name. New categories appear at the end. Channel settings also include the topic, visibility, posting permissions, and archiving. Admins and moderators use a post’s **Message actions** to pin, unpin or remove it. Removing a root post also removes its replies. Members can open the pin icon in a channel to see its pinned posts. Open Members separately. In Messages, use Notes to self to check encrypted persistence with a single tester.
4. Sign out and revisit a member-only route. The app should return to Events.

The preview authenticates to the official Satlantis development API. The staging server keeps its wallet session in memory, bound to the authenticated BIES session and public key. A database migration records submitted invoice hashes so a timeout or repeated tap cannot submit the same payment twice. Ticket links are stored on the device. Automatic holder-ticket import, embedded checkout, event publishing and member-only Satlantis listings require confirmed partner capabilities. The QA run exercised the wallet interface without sending Bitcoin or buying tickets.

## Copying the live app content

The member database holds the directory listings, business teams, reviews, discoverable profiles, talents, opportunities and published BIES events in their standard tables. The member Events screen combines those records with Satlantis. Run `copy-app-content.cjs export SOURCE` on the source host and `copy-app-content.cjs import TARGET SNAPSHOT` at the destination. Protect the intermediate file as member data. Copy the referenced files from public uploads and their matching thumbnails into preview storage. The media command verifies source SHA-256 checksums and updates only fields that still match the imported values. Import is transactional, matches existing accounts by public key and preserves existing rows. Production credentials, private messages, wallet data and private events are outside the copy.
