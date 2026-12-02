# VR Sticky Notes

A multi-user VR space that runs in the browser. Create as many rooms as you need. In each room people walk around together, talk over their microphones, bring in 3D models and PDF documents, and leave sticky-note comments on pin boards, on models, or on specific PDF pages.

| Device | How it works |
|---|---|
| Computer (Chrome, Edge, Firefox, Safari) | Drag to look, WASD / arrows to move, hold Shift to sprint, Space to jump, Q / E to turn, click a surface to post a note |
| Phone / tablet (iPhone, Android, iPad) | Two on-screen sticks: left stick to move, right stick to look around, plus the gyroscope (turn the phone to look; switch it off with the phone button at the top). **Run** toggles sprinting and **Jump** jumps (both beside the look stick). Tapping never moves you; it only selects boards, notes, models and PDFs |
| Meta Quest / other WebXR headsets | Press **VR**. Point and pull the trigger. Left stick walks (click it to sprint), right stick snap-turns (click it to jump), **A** or **X** toggles your mic, **B** toggles fly, **Y** opens the site objects. Squeeze a grip on a model or site object to grab it. Notes are typed on a floating keyboard with quick phrases |
| Cardboard-style phone VR (Android Chrome) | Press **VR**, aim the ring in the middle of your view with your head, and press the Cardboard button: on the floor to walk there, on a surface to leave a note, on a button or doorway to use it |

## Features

- **High bay hall**: every room is a 48 x 48 m, 12 m tall high bay modelled on the Kemper Hall high bay: sealed concrete floor, translucent wall panels on the left, concrete block walls, a maroon steel frame with diagonal bracing, girders and joists under a corrugated roof deck, blue spiral ducts, high-bay lights, the lab window on the back wall and a large overhead garage door on the front wall. It is kept simple so it runs smoothly on standalone headsets such as Quest 3. It holds **15 booths**: 5 along the left wall (1-5), 5 along the back wall (6-10) and 5 along the right wall (11-15). Each booth is 7.2 m wide, 4.25 m deep and 3.4 m tall, filling the bay between two wall columns. Sticky notes can be pinned on its back wall and on both side walls (click, tap or aim at the wall). It has a sign with the booth number and its main exhibit, a back-wall spot for the main PDF (a little left of centre), two PDF stands along the left side, a model pedestal (0.45 m) on the right and a **+ Add** sign while it still has room. The middle of the hall is left open; the room name is shown under the lab window on the back wall. You arrive by the garage door.
- **Realistic lighting**: reflections from a generated environment that matches the high bay, soft sun shadows (re-drawn only when something moves, so it stays smooth on headsets), oak booth floors, felt pin boards and track-lit booth walls.  Uploaded models get reflections and cast shadows too. All textures are generated in the browser, so nothing extra downloads.
- **Graphics setting**: tap the room name at the top left and choose **Detailed** or **Fast**. Fast turns off shadows and reflections. Computers and phones start in Detailed, standalone headsets (Quest) in Fast; the choice is remembered on that device.
- **Rooms**: the start screen lists rooms with who is in them and how many notes and files they have. Anyone can create a room (name, description, optionally *unlisted* so only people with the link find it). Each room has its own link: `https://your-site/?room=tcm-366-clash-review`.
- **Uploads for everyone**: anyone in a room can add 3D models (`.glb`, single-file `.gltf`, `.obj`) and PDFs. **Each booth holds 1 model and 3 PDFs**: the first PDF hangs on the booth's back wall, larger (up to 1.5x, sized to fit under the sign), and the next two go on stands along the left side at normal size (the model's pedestal is on the right); the server enforces this. Choose a booth in the upload sheet (or tap a booth's **+ Add** sign); the file goes into the right slot, sized to fit. Everyone sees it right away.
  - Models are automatically centred and set on their plinth (Revit exports often sit far away at survey coordinates) and scaled to fit the booth; **Real size (1:1)** in the adjust panel restores true scale.
  - PDFs show **<** and **>** page arrows at the sides of the page (mouse, touch, laser and gaze), and the object menu that opens when you click a PDF has **Previous / Next** page buttons too, so turning pages works even while the menu is open. In VR the menu opens low and to the side so it never covers the page. The page is shared, so everyone sees the same sheet.
  - **Click (or point at) a model or PDF** to open its menu: **Add sticky note here** (exactly where you clicked), **Move, rotate or resize** (size slider, 1:1, fit booth, rotation, nudge left/right/away/closer/up/down, reset position, bring in front of me; everyone sees changes live), **Replace** with a new file (keeps its place and sticky notes) and **Remove**. Anyone can adjust; only the uploader, the room creator or the admin can replace or remove. Works in VR too, with floating panels (replacing a file needs a phone or computer).
  - The **Objects** panel lists everything by booth with Go to, Adjust, page turning, Replace and Remove.
- **Adjust in VR**: the headset's Move, rotate or resize panel has **Size** and **Turn** sliders like the ones on screens: point the laser at a bar, hold the trigger and slide (it follows the laser until you let go). Real size 1:1, Fit the booth, small moves and **Reset position** are buttons.
- **Grab models and site objects in VR**: point a controller at one and squeeze the **grip**. While you hold it, it follows your hand and turns every way your hand turns (tilt it, roll it, turn it). Push the thumbstick forward or back to push it away or pull it closer, and left or right to spin it around its own vertical (walking with that stick pauses while you hold something). Grab with **both** grips to resize it: spread your hands apart to make it bigger, bring them together to make it smaller, and turn the line between your hands to rotate it. Let go to drop it; everyone sees it move live. **Stand upright** in its menu takes away any tilt, and **Reset position** puts a model back on its booth plinth.
- **Survey ranking board** (admin): rank the groups from a Microsoft Forms (or Google Forms) survey on a two-sided display standing in the middle of the hall, seen by everyone in the room, in VR too. In Forms open **Responses > Open results in Excel** (or **... > Download a copy**), then in the app press **People** (or **Objects**) > **Survey ranking board** and upload the .xlsx (or a .csv). It works out which question names the group (for example "Which group are you evaluating?") and adds up the rating questions (numbers, star ratings, or agree / disagree counted 1-5) for each response; a survey with one rating question per group ("Rate Group 1", "Rate Group 2") works too. Rank by **total score** or **average per response** (fairer when groups get different numbers of responses), pick the questions, rename the board, hide it, or move it in front of you. Upload a newer export any time to update it; the same form keeps your choices. Names, emails, times, ID questions and comments are dropped when the file is read and never stored. Forms has no public link the app could read on its own, so the board updates when you upload.
- **Site objects**: miniature **tower crane**, **mobile crane**, **site office trailer**, **dump truck**, **fence** (6 m), **gate** (6 m), **entrance sign** and a row of **traffic cones**, for laying out a construction site on a student's model. In a Quest, press **Y** (the Quest's own menu button is kept by the headset and never reaches web pages); on a computer or phone open **Objects > Site objects**. Pick one, then point at the model and pull the trigger (or click): it stands on that spot, facing you, at real size for the model's scale, and from then on moves, turns and scales with the model. Keep pulling the trigger to place more of the same; press **Y** (or Esc) when done. Click or point at a placed object for **Move it**, **Turn 45°**, **Bigger**, **Smaller**, **Stand upright**, **Place another** and **Remove** (press twice in VR). Placed on the floor instead, it takes the scale of the nearest model. Removing a model removes the site objects on it. They are built from simple shapes in the browser (no files to upload) and saved with the room; anyone in the room can add, move or remove them.
- **VR interface**: headset panels, buttons, sliders, the keyboard and messages use the same light panels, blue buttons and Archivo lettering as the screen version.
- **Section cuts on models**: click a model and choose **Section cut**. Pick **Horizontal** (a plan cut, starting 1.2 m above the base on buildings), **Vertical, side to side** or **Vertical, front to back**, then drag the slider or use - and + (5 cm steps) to move the cut (in VR, hold the trigger on the bar and slide). A cut never removes the whole model: a plan cut keeps at least the bottom 0.5 m (and never less than 6% of the height), a vertical cut at least 6%, so the model can always still be pointed at and clicked. **Flip** swaps which side is removed; a vertical cut starts by removing the half nearer to you. Cut walls and slabs are filled solid red so the section reads clearly, glass stays see-through, and clicks and sticky notes ignore the removed part. Everyone in the room sees the same cut and it is saved with the room. Works on screens and in VR (Quest and Cardboard use a panel with the same choices).
- **Who can remove or replace things**: anyone in the room can replace or remove an uploaded model or PDF (screens ask for confirmation; in VR, press Remove twice). Removing deletes its sticky notes too and cannot be undone, apart from Render's daily disk snapshot. Room shortcuts (doorways) and booth form links can only be changed by the person who made them, the room creator or the admin. The app recognises people per browser, so to manage your own doorways and form links from another device, press the people button on the device you made them from, copy the link under **Your other devices** and open it on the other device (keep it private). As the admin, open any room once on each device with `?admin=YOUR_ADMIN_KEY` added to the address (the key is under Environment in the Render dashboard); the device remembers it until you press **Stop being admin here**.
- **Google or Microsoft Form on each booth**: press **+ Form link** on the post at the left of a booth entrance and paste a Google Forms link (forms.gle/... or docs.google.com/forms/...) or a Microsoft Forms link (forms.office.com/... or forms.cloud.microsoft/...), with optional sign text. The sign turns green and anyone can press it to open the form in a new tab (in a headset this leaves VR). Anyone can add a link to a booth that has none; only the person who added it, the room creator or the admin can change or remove it. The room creator or admin can put one link on all 15 booths. Put `{booth}` as the answer to a text question in a pre-filled link (Google Forms: *Get pre-filled link*; Microsoft Forms: *Get pre-filled URL*) and it is replaced with the booth number, so one form can tell you which booth each answer is about. Only Google Forms and Microsoft Forms links are accepted, and links are saved with the room.
- **Animated models**: animations stored in an uploaded glTF/GLB (rigged characters, crane or construction sequences, moving parts) play on their own and loop. Click the model: the object menu has **Pause / Play**, a **Loop** switch (with it off, the animation plays once and stops on its last frame; **Replay** starts it again) and, when the file has more than one animation, a list to pick one (in VR: **Next anim**). Everyone in the room sees the same frame at the same time (the timing comes from the server clock) and the state is saved with the room. A moving model casts no shadow while it plays (the shadow map is only redrawn when something changes, to keep headsets smooth) and casts one again when paused or finished.
- **Research heatmaps (admin only)**: in the people / room panel the admin can switch on recording of **where people stand** (once a second, 0.5 m floor cells) and **where people point their heads** (twice a second, a ray from the centre of the view; it counts only when the head is fairly still and the ray hits something within 8 m; this is head direction, not eye tracking). Everyone in the room sees a red **Recording** notice while it is on. The admin can show either map in the room (a glow on the floor; a glow on each PDF page and dots on models and walls), download every sample as a CSV (anonymous participant code, device, position, what was looked at, booth, PDF page and spot on the page), and **wipe** a room's heatmaps. The admin's own movement is left out unless *Include my own movement* is ticked. Totals are kept in `heat.json` and samples in `heat-log.csv` in the room's folder, so they survive restarts on a persistent disk; about 1.5 MB of CSV per person per hour.
- **Heavy models made light automatically**: Revit exports usually arrive as thousands of separate objects (every mullion, glass panel and fitting), and each costs a draw call every frame, which is what slows headsets down. When a model has more than 24 objects and does not animate, objects that share a material are merged into one mesh as it loads (a test Revit export went from about 4,000 draw calls to 66, looking the same). Section cuts, sticky notes and clicks work as before. On headsets and phones, textures larger than 2048 px are scaled down on load. The Objects list shows each model's triangles, parts and texture memory, and flags models that are still heavy for headsets (over 500k triangles, 300 parts or 200 MB of textures); the uploader gets the same warning. Add `&merge=off` to a room link to compare without merging. Big merged meshes also get a spatial index (three-mesh-bvh), so pointing a laser, mouse or gaze at a model checks only the triangles near the ray instead of all of them (about 12x faster on a 113k-triangle class model).
- **Model draw distance**: uploaded models, and the separate parts inside big models, are hidden when they are farther away than the draw distance, which keeps full booths and large buildings smooth. Change it under the people / room button (the slider runs from 10 m to 150 m, or No limit). Each device remembers its own setting; defaults are 25 m on headsets, 35 m on phones and tablets, and 80 m on computers. Distance is measured to the nearest point of each part, so a floor you stand on never disappears. Sticky notes, PDFs, booths and avatars are not affected. Add `&draw=40` to a room link to try a value without saving it.
- **Fly mode**: press **Fly** to float freely in the direction you look, over and through models. Computer: WASD, Space up, Shift down, F toggles. Phone: the left stick flies where you look, hold the arrow buttons to rise or sink. Quest: left stick flies where you look, right stick up/down rises and sinks, B toggles. Cardboard: aim at the sky and press the button. Tap or aim at the floor to land.
- **Room shortcuts**: from inside a room, open **Objects > Add room shortcut** to create a new room (or pick an existing one). A doorway appears in front of you, and the new room gets a doorway back. Walking through switches rooms without reloading, so headset users stay in VR. Deleting a room also removes doorways that point to it.
- **Rigged avatars that walk, run and jump**: everyone appears as a low-poly 3D figure with idle, walk, run and jump animations. When you move, sprint, jump or fly, everyone else sees your avatar do the same; the head turns and tilts to show where you are looking and nods while you talk, the body turns to follow, and a soft shadow sits under the feet (it stays on the floor when you jump or fly). Each figure is about 5,200 triangles plus 200 to 1,100 per accessory, with one shared texture, so a full room still runs on a Quest. The models (about 1 MB in total) are in `public/avatars/` and download once.
- **Avatar customization**: shirt and trouser color, skin tone, hair style (short, medium, long, bun, ponytail, curly, bald) and hair color, headwear (hard hat in yellow, white or orange, cap, beanie, headphones, headscarf), glasses or safety glasses, a beard, and a hi-vis vest. Set it in the lobby (**Customize**) or in a room (tap the room name, then **Customize avatar**); everyone sees changes right away.
- **Sticky notes**: six colors, up to 280 characters, +1 votes, edit and delete your own. Notes placed on a model move and scale with it. Notes placed on a PDF belong to that page and only show on that page.
- **Voice chat**: peer-to-peer audio (WebRTC). Voices fade with distance and a green ring shows who is talking.
- **Webcam**: press **Camera** in the bottom bar to share your webcam. Everyone in the room sees your picture on a small screen floating above your avatar (it always turns to face them), and you get a small preview at the top left. Press again to stop. The camera is off when you join, and the People panel shows who has it on. Video is kept small (320 x 240, about 15 frames a second) so it works on phones. Headsets without a front camera (Quest) can still see other people's cameras.
- **Export**: the room panel has **Download notes (CSV)** with text, author, votes, timestamps, what the note is on (room, model, or PDF and page) and position.

## Getting Revit content in

**3D model**: Revit does not export glTF on its own. Either:
1. In Revit, open a 3D view and use **File > Export > FBX**. Open the FBX in Blender (free) and use **File > Export > glTF 2.0**, format **glTF Binary (.glb)**. Or
2. Install a glTF exporter add-in for Revit and export `.glb` directly.

Tips: hide furniture, site, and detail you do not need before exporting. Files under about 30 MB load well on phones and headsets (the upload limit is 80 MB). Draco-compressed GLB files are supported.

**Drawings and sheets**: print or export them to PDF (up to 40 MB).

## Run it on your computer

Requires Node.js 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. Microphone and VR need **HTTPS** on anything other than `localhost`, so to test with phones or a headset, deploy it (below) or use a tunnel such as `npx localtunnel --port 3000` or `cloudflared tunnel --url http://localhost:3000`.

## Put it online (free option: Render)

1. Create a GitHub repository and upload this folder (everything except `node_modules` and `data`).
2. On https://render.com choose **New > Blueprint** and pick the repository. `render.yaml` sets everything up, including a random `ADMIN_KEY`.
3. Render gives you an `https://...onrender.com` address to share.

On the free plan the server goes to sleep when nobody has visited for a while (the next first load is slow), and its disk is wiped when it restarts or redeploys. That deletes rooms, notes **and uploaded files**. For a class or study that runs over weeks, add a Render persistent disk (paid) and set `DATA_DIR` to its mount path, or run it on any server or VM with Node.js. Download the CSV after important sessions either way.

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DATA_DIR` | `./data` | Where rooms, notes and uploads are saved |
| `ADMIN_KEY` | none | Open the site with `?admin=YOUR_KEY` to delete any note, object or room |
| `ICE_SERVERS` | Google STUN | JSON list of STUN/TURN servers for voice (see below) |
| `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` | none | Cloudflare Realtime TURN key, for voice and video on networks that block it (see below) |
| `MAX_MODEL_MB` / `MAX_PDF_MB` | `80` / `40` | Upload size limits |
| `MAX_ROOM_MB` | `500` | Total upload storage per room |
| `MAX_ITEMS_PER_ROOM` | `75` | Models, PDFs and doorways per room (15 booths x 4 files = 60) |
| `MAX_ROOMS` | `200` | Number of rooms |
| `MAX_USERS_PER_ROOM` | `16` | People in one room at once |
| `MAX_NOTES_PER_ROOM` | `500` | Notes per room |

### Voice on strict networks (campus Wi-Fi, some cellular)

Voice and camera are peer-to-peer. On most networks that works with STUN. Some institutional, hotel and phone networks block it; then you need a TURN relay. You can tell when this happens: the people list shows "can't connect voice/camera" next to the person, their camera screen says "Camera can't connect", and a message says a network is blocking the direct connection.

**Easiest: Cloudflare Realtime TURN** (first 1,000 GB a month free, then $0.05/GB; it also listens on port 443, which networks rarely block):

1. Sign in to dash.cloudflare.com (a free account is fine), open **Realtime** (formerly Calls) > **TURN Server**, and create a TURN key. Copy its **Turn Token ID** and **API Token** (the token is shown once).
2. In Render, open the service > **Environment** and add `TURN_KEY_ID` (the token ID) and `TURN_KEY_API_TOKEN` (the API token). Save; the service restarts.
3. The log shows `TURN relay ready (Cloudflare)`. Browsers then get relay credentials (valid 24 hours, renewed every 6) with the app's settings, and fall back to the relay automatically when a direct connection is blocked. Everyone should reload the page once.

**Any other TURN provider or your own `coturn` server:** set the servers directly:

```
ICE_SERVERS=[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:443?transport=tcp","username":"USER","credential":"PASS"}]
```

Voice and video use a full mesh (everyone sends directly to everyone). Voice works well for about 8 people. Each camera that is on costs every other person about 0.2 Mbit/s to download and its owner about 0.2 Mbit/s per viewer to upload, so with cameras on keep it to about 6 to 8 people, or ask only presenters to turn theirs on. The same TURN note above applies to video.

## Good to know

- There are no accounts. Ownership of notes, uploads and rooms is tied to the browser that made them, so clearing site data means you can no longer edit or delete them yourself. Use `ADMIN_KEY` for moderation.
- Uploaded files are visible to anyone who can open the room link. Do not upload confidential drawings to a public deployment.
- The 3D text uses A-Frame's Roboto font from `cdn.aframe.io`. If that CDN is blocked on a network, 3D labels appear blank (tap a note to read it in the panel). The 3D text can only show basic Latin characters; other characters show as `?` in 3D but display fine in the panels.
- Built with A-Frame 1.8, PDF.js 4.10 and the `ws` WebSocket library, all served from `node_modules`. No database.

## Files

```
server.js            HTTP + WebSocket server: rooms, uploads, notes, poses, voice signaling, CSV export
public/index.html    Scene and interface
public/app.js        Client: rooms, networking, notes, models, PDFs, avatars, voice, VR keyboard
scoreboard.js        Reads a Forms results export and ranks the groups
public/props.js      Site objects (tower crane, trailer, truck, fence...) built from simple shapes
public/components.js A-Frame components: movement, avatar smoothing and animation, name tags
public/avatar.js     The avatar figure (3D build and 2D portrait)
public/visuals.js    Lighting, reflections, shadows and generated materials
public/style.css     Interface styles
render.yaml          One-click deploy on Render
```
