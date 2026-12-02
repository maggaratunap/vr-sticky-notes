/* VR Sticky Notes - client
   Rooms, presence, sticky notes, shared 3D models and PDF documents, and voice chat (WebRTC mesh). */
(function () {
  'use strict';

  const THREE = AFRAME.THREE;
  const $ = (s) => document.querySelector(s);
  const scene = $('#scene');
  const params = new URLSearchParams(location.search);

  // ---------------- small utils ----------------
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  };
  const randHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  const cleanSlug = (r) => String(r || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmtMB = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const ago = (ts) => {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(ts).toLocaleDateString();
  };
  function el(tag, attrs, parent) {
    const e = document.createElement(tag);
    for (const k in (attrs || {})) {
      if (k === 'class') e.className = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(e);
    return e;
  }
  function wrapLines(text, width) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (let word of para.split(/\s+/)) {
        while (word.length > width) {
          if (line) { out.push(line); line = ''; }
          out.push(word.slice(0, width)); word = word.slice(width);
        }
        if (!word) continue;
        if (!line) line = word;
        else if ((line + ' ' + word).length <= width) line += ' ' + word;
        else { out.push(line); line = word; }
      }
      out.push(line);
    }
    while (out.length > 1 && out[out.length - 1] === '') out.pop();
    return out;
  }
  // 3D text uses a Latin-only font: replace characters it cannot draw.
  const font3d = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E\n]/g, '?');

  // ---------------- state ----------------
  const device = AFRAME.utils.device;
  const DEVICE = device.isMobileVR() ? 'headset' : device.isMobile() ? 'phone' : 'desktop';
  let ROOM = cleanSlug(params.get('room'));
  // The admin key is remembered on this device once it has worked (open a room link with ?admin=KEY once).
  let ADMIN = params.get('admin') || store.get('vsn.admin') || '';
  // A "your other devices" link (#me=...) makes this browser count as the person who made it,
  // so what they uploaded can be managed from here too.
  const meLink = /(?:^#|&)me=([0-9a-f]{32})(?:&|$)/.exec(location.hash);
  if (meLink) { store.set('vsn.key', meLink[1]); try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ } }
  let KEY = store.get('vsn.key');
  if (!KEY) { KEY = randHex(16); store.set('vsn.key', KEY); }

  let config = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    noteColors: ['#ffe066', '#ff9ebb', '#a8e06c', '#8fd3fe', '#ffb870', '#d7b8ff'],
    userColors: ['#e4572e', '#2e86ab', '#3bb273', '#f3a712', '#8e44ad', '#e84393', '#16a085', '#d35400'],
    maxText: 280, maxModelMB: 80, maxPdfMB: 40
  };

  const me = { id: null, name: '', color: '', muted: true, isAdmin: false };
  let roomInfo = { slug: ROOM, name: ROOM, desc: '', mine: false };
  const peers = new Map(); // id -> { info, el, pc, transceiver, pending, audio }
  const notes = new Map(); // id -> { data, el }
  const items = new Map(); // id -> { data, root, inner, content, size, ... }
  const boothLinks = new Map(); // booth number -> { url, label, author, mine }
  let heatRec = { pos: false, gaze: false, self: false }; // research recording in this room (everyone knows)
  let heatAdmin = null; // recording details for the admin
  let clockOffset = 0; // server clock minus this device's clock, in ms
  const serverNow = () => Date.now() + clockOffset;
  let ws = null;
  let joined = false;
  let reconnectDelay = 1000;
  let lastNoteColor = store.get('vsn.noteColor') || config.noteColors[0];
  const justUploaded = new Set();

  // ---------------- problem reports ----------------
  // Errors that would otherwise only show in a browser's developer console (which a headset
  // doesn't have) are sent to the server log, so they can be read in the Render dashboard.
  let reportsLeft = 12;
  function reportProblem(where, e) {
    if (reportsLeft-- <= 0) return;
    const msg = e ? `${e.name || 'Error'}: ${e.message || e}` : 'unknown';
    try {
      fetch('/api/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ where, msg: msg.slice(0, 300), ua: navigator.userAgent, device: typeof DEVICE === 'string' ? DEVICE : '' }) }).catch(() => {});
    } catch (err) { /* offline */ }
  }
  window.addEventListener('error', (ev) => reportProblem('page', ev.error || { message: ev.message }));
  window.addEventListener('unhandledrejection', (ev) => reportProblem('promise', ev.reason));

  // ---------------- toast ----------------
  let toastTimer;
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
    if (scene.is('vr-mode')) vrToast(msg, ms);
  }
  let vrToastTimer;
  function vrToast(msg, ms = 2200) {
    const t = $('#vrToast');
    t.setAttribute('vui', { kind: 'text', label: msg, w: 0.62, size: 0.021, weight: 500, color: '#ffffff', align: 'center', anchor: 'center', bg: 'rgba(38, 43, 51, 0.92)', top: true });
    t.setAttribute('visible', true);
    clearTimeout(vrToastTimer);
    vrToastTimer = setTimeout(() => t.setAttribute('visible', false), ms);
  }

  // ---------------- lobby & rooms ----------------
  function swatches(container, colors, current, onPick, square) {
    container.innerHTML = '';
    colors.forEach((c) => {
      const b = el('button', { type: 'button', class: 'swatch' + (square ? ' square' : ''), 'aria-label': 'Color ' + c, 'aria-pressed': String(c === current) }, container);
      b.style.background = c;
      b.addEventListener('click', () => {
        container.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-pressed', 'false'));
        b.setAttribute('aria-pressed', 'true');
        onPick(c);
      });
    });
  }

  async function loadConfig() {
    try {
      const r = await fetch('/api/config', { cache: 'no-store' });
      if (r.ok) Object.assign(config, await r.json());
    } catch (e) { /* defaults */ }
    if (!config.noteColors.includes(lastNoteColor)) lastNoteColor = config.noteColors[0];
  }

  let roomList = [];
  let selectedRoom = null; // { slug, name, desc, ... }

  function roomMeta(r) {
    const bits = [];
    bits.push(r.online ? `${r.online} here now` : 'nobody here');
    bits.push(`${r.notes || 0} note${r.notes === 1 ? '' : 's'}`);
    if (r.items) bits.push(`${r.items} file${r.items === 1 ? '' : 's'}`);
    if (r.unlisted) bits.push('unlisted');
    return bits.join(' · ');
  }

  function renderRoomList() {
    const box = $('#roomList');
    box.innerHTML = '';
    const list = [...roomList];
    if (selectedRoom && !list.some((r) => r.slug === selectedRoom.slug)) list.unshift(selectedRoom);
    if (!list.length) { el('p', { class: 'fine' }, box).textContent = 'No rooms yet. Create one.'; return; }
    for (const r of list) {
      const b = el('button', { type: 'button', class: 'room-row', role: 'option', 'aria-selected': String(!!selectedRoom && selectedRoom.slug === r.slug) }, box);
      el('b', {}, b).textContent = r.name;
      if (r.desc) el('span', { class: 'desc' }, b).textContent = r.desc;
      el('span', { class: 'meta' }, b).textContent = roomMeta(r);
      b.addEventListener('click', () => { selectedRoom = r; renderRoomList(); updateJoinLabels(); });
    }
  }

  function updateJoinLabels() {
    $('#joinMic').disabled = !selectedRoom || !window.RTCPeerConnection || !navigator.mediaDevices;
    $('#joinMuted').disabled = !selectedRoom;
  }

  async function loadRooms() {
    try {
      const r = await fetch('/api/rooms', { cache: 'no-store' });
      roomList = (await r.json()).rooms || [];
    } catch (e) { roomList = []; }
    if (ROOM && (!selectedRoom || selectedRoom.slug !== ROOM)) {
      selectedRoom = roomList.find((r) => r.slug === ROOM) || null;
      if (!selectedRoom) {
        try {
          const r = await fetch(`/api/rooms/${encodeURIComponent(ROOM)}`, { cache: 'no-store' });
          if (r.ok) selectedRoom = (await r.json()).room;
        } catch (e) { /* ignore */ }
      }
      if (!selectedRoom) selectedRoom = { slug: ROOM, name: ROOM, desc: 'New room (will be created when you join)', unlisted: true, online: 0, notes: 0, items: 0 };
    }
    if (!selectedRoom) selectedRoom = roomList.find((r) => r.slug === 'main') || roomList[0] || null;
    renderRoomList();
    updateJoinLabels();
  }

  function initLobby() {
    $('#nameInput').value = store.get('vsn.name') || '';
    loadAvatar();
    $('#customizeBtn').addEventListener('click', openAvatarEditor);

    $('#newRoomBtn').addEventListener('click', () => { $('#createRoom').hidden = false; $('#roomName').focus(); });
    $('#cancelRoom').addEventListener('click', () => { $('#createRoom').hidden = true; });
    $('#createRoom').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#createRoom button[type=submit]');
      btn.disabled = true;
      try {
        const r = await fetch('/api/rooms', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: $('#roomName').value, desc: $('#roomDesc').value, unlisted: $('#roomUnlisted').checked, key: KEY })
        });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || 'Could not create the room.');
        selectedRoom = data.room;
        $('#createRoom').hidden = true;
        $('#createRoom').reset();
        $('#lobbyMsg').textContent = `Room "${data.room.name}" created. Its link: ${location.origin}/?room=${data.room.slug}`;
        await loadRooms();
      } catch (err) {
        $('#lobbyMsg').textContent = err.message;
      } finally { btn.disabled = false; }
    });

    const go = (withMic) => join(withMic).catch((e) => { console.error(e); $('#lobbyMsg').textContent = 'Could not join: ' + e.message; });
    $('#joinMic').addEventListener('click', () => go(true));
    $('#joinMuted').addEventListener('click', () => go(false));
    if (!window.RTCPeerConnection || !navigator.mediaDevices) {
      $('#lobbyMsg').textContent = 'Voice chat needs a secure (https) page and a browser with microphone support.';
    }
    loadRooms();
  }

  async function join(withMic) {
    if (!selectedRoom) return;
    me.name = $('#nameInput').value.trim().slice(0, 24) || 'Guest ' + Math.floor(Math.random() * 90 + 10);
    store.set('vsn.name', me.name);
    saveAvatarLocal();
    ROOM = selectedRoom.slug;
    const u = new URL(location.href); u.searchParams.set('room', ROOM); history.replaceState(null, '', u);
    unlockAudio();
    if (TOUCH_UI && gyroOn) requestGyroPermission(); // must come straight from the Join tap on iPhone
    if (withMic) {
      $('#lobbyMsg').textContent = 'Asking for microphone access...';
      const ok = await startMic();
      me.muted = !ok;
      if (!ok) toast('Microphone unavailable. You joined muted.');
    } else me.muted = true;
    $('#lobby').hidden = true;
    $('#hud').hidden = false;
    $('#roomLabel').textContent = selectedRoom.name;
    joined = true;
    updateMicUI();
    placeAtSpawn();
    setupTouchControls();
    connect();
    startPoseLoop();
    if (TOUCH_UI) toast('Left stick to move. Right stick or turn your phone to look around. Tap a board, model or PDF to interact.', 5200);
    else if (DEVICE === 'desktop') toast('Drag to look, WASD to move, Shift to sprint, Space to jump. Click a board, model or PDF to leave a note.', 5000);
    else toast('Press VR to enter. Point and pull the trigger to leave a note.', 4200);
  }

  // ---------------- networking ----------------
  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?room=${encodeURIComponent(ROOM)}`);
    ws.onopen = () => {
      reconnectDelay = 1000;
      send({ type: 'hello', name: me.name, color: me.avatar.shirt, avatar: me.avatar, device: DEVICE, muted: me.muted, cam: !!me.cam, key: KEY, admin: ADMIN || undefined });
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      try { handle(m); } catch (e) { console.error('handler error', m.type, e); }
    };
    ws.onclose = () => {
      for (const id of [...peers.keys()]) removePeer(id);
      updatePeopleCount();
      if (!joined) return;
      toast('Connection lost. Reconnecting...');
      setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 15000);
    };
  }

  function handle(m) {
    switch (m.type) {
      case 'welcome': {
        me.id = m.id;
        me.isAdmin = !!m.isAdmin;
        if (m.now) clockOffset = m.now - Date.now(); // so shared animations line up on every device
        if (ADMIN) {
          if (me.isAdmin) store.set('vsn.admin', ADMIN);
          else { if (params.get('admin')) setTimeout(() => toast('That admin key was not accepted.', 4000), 3000); store.set('vsn.admin', ''); ADMIN = ''; }
        }
        if (meLink) setTimeout(() => toast('This device is now linked: it counts as you, so you can manage what you uploaded.', 5000), 3200);
        roomInfo = m.room;
        $('#roomLabel').textContent = roomInfo.name;
        if ($('#roomTitle3d')) $('#roomTitle3d').setAttribute('text', { value: font3d(roomInfo.name).toUpperCase().slice(0, 34) });
        document.title = `${roomInfo.name} - VR Sticky Notes`;
        for (const id of [...notes.keys()]) removeNote(id);
        const incoming = new Set(m.items.map((i) => i.id));
        for (const id of [...items.keys()]) if (!incoming.has(id)) removeItem(id);
        m.items.forEach(addItem);
        m.notes.forEach(addNote);
        for (const id of [...props.keys()]) removeProp(id);
        (m.props || []).forEach(addProp);
        board = m.board || null; boardAdminData = m.boardAdmin || null;
        renderBoard();
        boothLinks.clear();
        (m.links || []).forEach((l) => boothLinks.set(l.booth, l));
        renderBoothLinks();
        setHeatRec(m.heatRec, m.heat, true);
        m.peers.forEach((p) => { addPeer(p); if (me.id < p.id) callPeer(p.id); });
        updatePeopleCount();
        toast(m.peers.length ? `Joined "${roomInfo.name}" with ${m.peers.length} other${m.peers.length > 1 ? 's' : ''}` : `Joined "${roomInfo.name}". Use Invite to bring others.`);
        break;
      }
      case 'peer-join':
        addPeer(m.peer);
        if (me.id < m.peer.id) callPeer(m.peer.id);
        updatePeopleCount();
        toast(`${m.peer.name} joined`);
        break;
      case 'peer-leave': {
        const p = peers.get(m.id);
        if (p) toast(`${p.info.name} left`);
        removePeer(m.id);
        updatePeopleCount();
        break;
      }
      case 'peer-update': updatePeer(m.peer); break;
      case 'pose': {
        const p = peers.get(m.id);
        if (p) {
          p.info.p = m.p; p.info.q = m.q; p.info.s = m.s | 0;
          const c = p.el.components && p.el.components['avatar-lerp'];
          if (c) c.setTarget(m.p, m.q, m.s);
        }
        break;
      }
      case 'speaking': {
        const p = peers.get(m.id);
        if (p) { p.el.querySelector('.av-ring').setAttribute('visible', !!m.on); p.el.avSpeaking = !!m.on; }
        break;
      }
      case 'note-add': addNote(m.note); break;
      case 'note-update': updateNote(m.note); break;
      case 'note-delete': removeNote(m.id); break;
      case 'item-add':
        addItem(m.item);
        if (!m.item.mine) toast(`${m.item.author} added "${m.item.name}"`);
        break;
      case 'item-update': updateItem(m.item); break;
      case 'item-replace':
        if (!m.item.mine && !justUploaded.has(m.item.id)) toast(`${m.item.updatedBy || 'Someone'} replaced "${m.item.name}"`);
        replaceItem(m.item);
        break;
      case 'item-delete': removeItem(m.id); break;
      case 'prop-add':
        addProp(m.prop);
        if (m.by === me.id && placing && !placing.moveId) toast(scene.is('vr-mode') ? 'Placed. Pull the trigger again for another, or press Y to finish.' : 'Placed. Click again for another, or press Esc to finish.', 2600);
        break;
      case 'prop-update': updateProp(m.prop); break;
      case 'board': board = m.board || null; renderBoard(); break;
      case 'board-admin': boardAdminData = m.board || null; refreshPanel('board'); break;
      case 'prop-delete': removeProp(m.id); break;
      case 'heat-rec': setHeatRec(m.rec, m.admin); break;
      case 'heat-data': drawHeat(m); break;
      case 'heat-wiped': toast('Heatmaps wiped. Recording continues if it is on.'); if (heatView !== 'off') requestHeat(); break;
      case 'booth-links': {
        m.links.forEach((l) => { if (l.url) boothLinks.set(l.booth, l); else boothLinks.delete(l.booth); });
        renderBoothLinks();
        if (boothFormN && m.links.some((l) => l.booth === boothFormN) && !$('#boothForm').hidden && $('#bfEditBox').hidden) showBoothForm(boothFormN);
        if (!m.byMe) {
          const one = m.links.length === 1 ? m.links[0] : null;
          toast(one ? `${m.by} ${one.url ? 'set the form link on' : 'removed the form link from'} booth ${one.booth}` : `${m.by} updated the form links on ${m.links.length} booths`);
        } else toast(m.links.length > 1 ? `Form link saved on ${m.links.length} booths.` : m.links[0].url ? `Form link saved on booth ${m.links[0].booth}.` : `Form link removed from booth ${m.links[0].booth}.`);
        break;
      }
      case 'signal': handleSignal(m.from, m.data); break;
      case 'room-deleted':
        joined = false;
        toast('This room was deleted. Returning to the room list...', 3000);
        setTimeout(() => { location.href = '/'; }, 2500);
        break;
      case 'error': toast(m.message || 'Something went wrong', 4000); if (m.code === 'room_full') joined = false; break;
      default: break;
    }
  }

  let poseTimer;
  function startPoseLoop() {
    const cam = $('#cam').object3D;
    const p = new THREE.Vector3(); const q = new THREE.Quaternion();
    let last = ''; let lastSent = 0;
    clearInterval(poseTimer);
    poseTimer = setInterval(() => {
      if (!me.id) return;
      cam.getWorldPosition(p); cam.getWorldQuaternion(q);
      const pa = p.toArray().map((v) => +v.toFixed(3));
      const qa = q.toArray().map((v) => +v.toFixed(3));
      // how you are moving, so your avatar walks, runs, jumps or floats for everyone else
      const rm = $('#rig').components['rig-move'];
      const st = rm ? rm.motionState() : 0;
      const key = pa.join() + qa.join() + st;
      const now = Date.now();
      if (key !== last || now - lastSent > 3000) { send({ type: 'pose', p: pa, q: qa, s: st }); last = key; lastSent = now; }
      updateVolumes(p);
    }, 100);
  }

  // ---------------- avatars ----------------
  // Choices (the server checks them too): shirt and trouser colour, skin tone, hair style
  // and colour, headwear, eyewear and a hi-vis vest. The figure itself is built in avatar.js.
  const AV = VSNAvatar.OPTIONS;
  function defaultAvatar() {
    return { shirt: config.userColors[Math.floor(Math.random() * config.userColors.length)], skin: AV.skin[1], hair: 'short', hairColor: AV.hairColor[1], pants: AV.pants[0], hat: 'none', eyes: 'none', beard: 'none', vest: false };
  }
  function cleanAvatar(a) {
    const d = defaultAvatar();
    a = a && typeof a === 'object' ? a : {};
    const has = (list, v) => list.some((x) => (Array.isArray(x) ? x[0] : x) === v);
    return {
      shirt: config.userColors.includes(a.shirt) ? a.shirt : d.shirt,
      skin: has(AV.skin, a.skin) ? a.skin : d.skin,
      hair: has(AV.hair, a.hair) ? a.hair : d.hair,
      hairColor: has(AV.hairColor, a.hairColor) ? a.hairColor : d.hairColor,
      pants: has(AV.pants, a.pants) ? a.pants : d.pants,
      hat: has(AV.hat, a.hat) ? a.hat : 'none',
      eyes: has(AV.eyes, a.eyes) ? a.eyes : 'none',
      beard: has(AV.beard, a.beard) ? a.beard : 'none',
      vest: a.vest === true
    };
  }
  function loadAvatar() {
    let saved = null;
    try { saved = JSON.parse(store.get('vsn.avatar') || 'null'); } catch (e) { /* ignore */ }
    if (!saved) { const old = store.get('vsn.color'); if (old) saved = { shirt: old }; }
    me.avatar = cleanAvatar(saved);
    me.color = me.avatar.shirt;
    renderAvatarSvg($('#lobbyAvatar'), me.avatar);
  }
  function saveAvatarLocal() { store.set('vsn.avatar', JSON.stringify(me.avatar)); }

  // 2D portrait (lobby and editor)
  const renderAvatarSvg = (container, a) => VSNAvatar.svg(container, a);

  // 3D figure: the rigged avatar (avatar.js) under the body entity, which turns with the person.
  // The models download once; anyone who joins before they arrive is built when they do.
  function buildAvatar(p) {
    if (!VSNAvatar.ready) {
      VSNAvatar.load().then(() => { if (peers.get(p.info.id) === p) buildAvatar(p); });
      return;
    }
    const a = cleanAvatar(p.info.avatar || { shirt: p.info.color });
    const key = JSON.stringify(a);
    if (p.avatarKey === key) return;
    p.avatarKey = key;
    const body = p.el.querySelector('.av-body').object3D;
    if (p.el.avFig) { body.remove(p.el.avFig.root); VSNAvatar.dispose(p.el.avFig); }
    const fig = VSNAvatar.build(a);
    body.add(fig.root);
    p.el.avFig = fig;
    p.el.querySelector('.av-tag').object3D.position.y = fig.top + 0.17;
    placeCamScreen(p);
  }

  function addPeer(info) {
    if (peers.has(info.id)) { updatePeer(info); return; }
    const root = el('a-entity', { 'avatar-lerp': '' }, $('#avatars'));
    root.object3D.position.fromArray(info.p || [0, 1.6, 0]);
    el('a-entity', { class: 'av-head' }, root);
    el('a-entity', { class: 'av-body' }, root);
    const tag = el('a-entity', { class: 'av-tag', billboard: '', position: '0 0.36 0' }, root);
    // hidden by setting object3D directly: a `visible` attribute can initialise late and hide a screen that just came on
    el('a-entity', { class: 'av-cam', billboard: '', position: '0 0.66 0' }, root).object3D.visible = false;
    const bg = el('a-plane', { class: 'av-tagbg', width: 0.6, height: 0.11 }, tag);
    bg.setAttribute('material', { color: '#1b1f27', shader: 'flat', opacity: 0.8, transparent: true });
    const name = el('a-entity', { class: 'av-name', position: '0 0 0.002' }, tag);
    name.setAttribute('text', { value: '', align: 'center', color: '#ffffff', width: 0.9, wrapCount: 22 });
    const ring = el('a-ring', { class: 'av-ring', 'radius-inner': 0.2, 'radius-outer': 0.235, visible: false, billboard: '' }, root);
    ring.setAttribute('material', { color: '#3bd17a', shader: 'flat', side: 'double' });
    peers.set(info.id, { info: { ...info }, el: root, pc: null, transceiver: null, pending: [], audio: null, avatarKey: null });
    updatePeer(info);
    root.addEventListener('loaded', () => {
      const cur = peers.get(info.id);
      if (cur && cur.info.p && cur.info.q) root.components['avatar-lerp'].setTarget(cur.info.p, cur.info.q, cur.info.s);
    }, { once: true });
  }

  function updatePeer(info) {
    const p = peers.get(info.id);
    if (!p) return;
    Object.assign(p.info, info);
    buildAvatar(p);
    updateCamScreen(p);
    const label = font3d(p.info.name + (p.info.muted ? '  (muted)' : ''));
    p.el.querySelector('.av-name').setAttribute('text', { value: label });
    p.el.querySelector('.av-tagbg').setAttribute('width', Math.max(0.3, label.length * 0.034 + 0.08));
    if (p.info.muted) { p.el.querySelector('.av-ring').setAttribute('visible', false); p.el.avSpeaking = false; }
    refreshPanel('people');
  }

  // Editor (lobby and in the room)
  let avDraft = null;
  function openAvatarEditor() {
    avDraft = Object.assign({}, me.avatar);
    const draw = () => {
      renderAvatarSvg($('#avatarPreview'), avDraft);
      const pick = (box, list, key) => {
        box.innerHTML = '';
        list.forEach(([v, label]) => {
          const b = el('button', { type: 'button', 'aria-pressed': String(avDraft[key] === v) }, box);
          b.textContent = label;
          b.onclick = () => { avDraft[key] = v; draw(); };
        });
      };
      pick($('#avHair'), AV.hair, 'hair');
      pick($('#avHat'), AV.hat, 'hat');
      pick($('#avEyes'), AV.eyes, 'eyes');
      pick($('#avBeard'), AV.beard, 'beard');
      $('#avVest').checked = !!avDraft.vest;
    };
    swatches($('#avShirt'), config.userColors, avDraft.shirt, (c) => { avDraft.shirt = c; renderAvatarSvg($('#avatarPreview'), avDraft); });
    swatches($('#avSkin'), AV.skin, avDraft.skin, (c) => { avDraft.skin = c; renderAvatarSvg($('#avatarPreview'), avDraft); });
    swatches($('#avHairColor'), AV.hairColor, avDraft.hairColor, (c) => { avDraft.hairColor = c; renderAvatarSvg($('#avatarPreview'), avDraft); });
    swatches($('#avPants'), AV.pants, avDraft.pants, (c) => { avDraft.pants = c; renderAvatarSvg($('#avatarPreview'), avDraft); });
    $('#avVest').onchange = () => { avDraft.vest = $('#avVest').checked; renderAvatarSvg($('#avatarPreview'), avDraft); };
    draw();
    openSheet('#avatarSheet');
  }
  $('#avSave').addEventListener('click', () => {
    me.avatar = cleanAvatar(avDraft);
    me.color = me.avatar.shirt;
    saveAvatarLocal();
    renderAvatarSvg($('#lobbyAvatar'), me.avatar);
    closeSheet('#avatarSheet');
    if (joined) { send({ type: 'profile', avatar: me.avatar }); toast('Avatar saved. Everyone here sees the new look.'); refreshPanel('people'); }
  });

  function removePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    if (p.pc) try { p.pc.close(); } catch (e) { /* ignore */ }
    if (p.audio) { p.audio.srcObject = null; p.audio.remove(); }
    if (p.video) { p.video.srcObject = null; p.video.remove(); }
    if (p.camMesh) { if (p.camMesh.tex) p.camMesh.tex.dispose(); p.camMesh.screen.material.dispose(); }
    if (p.el.avFig) { VSNAvatar.dispose(p.el.avFig); p.el.avFig = null; }
    if (p.el.parentNode) p.el.parentNode.removeChild(p.el);
    peers.delete(id);
    refreshPanel('people');
  }

  function updatePeopleCount() { $('#peopleCount').textContent = String(peers.size + 1); }

  // ---------------- voice (WebRTC mesh) ----------------
  let audioCtx = null;
  let localStream = null;
  let localTrack = null;
  const blockedAudio = new Set();

  function unlockAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* no web audio */ }
    blockedAudio.forEach((a) => a.play().then(() => blockedAudio.delete(a)).catch(() => {}));
  }
  ['pointerdown', 'keydown', 'touchend'].forEach((t) => window.addEventListener(t, () => { if (blockedAudio.size) unlockAudio(); }, { passive: true }));

  async function startMic() {
    if (localTrack) return true;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { console.warn('mic error', e); return false; }
    localTrack = localStream.getAudioTracks()[0];
    localTrack.enabled = !me.muted;
    for (const p of peers.values()) if (p.transceiver) p.transceiver.sender.replaceTrack(localTrack).catch(() => {});
    startSpeakingDetector();
    return true;
  }

  async function setMuted(muted) {
    if (!muted && !localTrack) {
      const ok = await startMic();
      if (!ok) { toast('Microphone blocked. Allow it in your browser settings.', 4000); return; }
    }
    me.muted = muted;
    if (localTrack) localTrack.enabled = !muted;
    send({ type: 'profile', muted });
    updateMicUI();
    if (muted) sendSpeaking(false);
    if (scene.is('vr-mode')) vrToast(muted ? 'Mic off' : 'Mic on', 1200);
  }

  function updateMicUI() {
    const b = $('#micBtn');
    b.classList.toggle('on', !me.muted);
    b.classList.toggle('off', me.muted);
    b.setAttribute('aria-label', me.muted ? 'Unmute microphone' : 'Mute microphone');
    const lbl = $('#micLbl');
    if (lbl) lbl.textContent = me.muted ? 'Muted' : 'Mic on';
    b.setAttribute('aria-pressed', String(!me.muted));
  }

  let speaking = false;
  function sendSpeaking(on) {
    if (on === speaking) return;
    speaking = on;
    $('#micMeter').classList.toggle('active', on);
    send({ type: 'speaking', on });
  }
  function startSpeakingDetector() {
    if (!audioCtx || !localStream) return;
    try {
      const src = audioCtx.createMediaStreamSource(localStream);
      const an = audioCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const buf = new Uint8Array(an.fftSize);
      let loudUntil = 0;
      setInterval(() => {
        if (me.muted) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        if (Math.sqrt(sum / buf.length) > 0.035) loudUntil = Date.now() + 350;
        sendSpeaking(Date.now() < loudUntil);
      }, 90);
    } catch (e) { /* analyser not available */ }
  }

  function getPC(id) {
    const peer = peers.get(id);
    if (!peer) return null;
    if (peer.pc) return peer.pc;
    const pc = new RTCPeerConnection({ iceServers: config.iceServers });
    peer.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'signal', to: id, data: { candidate: e.candidate.toJSON() } }); };
    // Browsers can sit in "checking" for a long time before giving up, so call it after 20 s.
    setTimeout(() => { if (peers.get(id) === peer && peer.pc === pc && !peer.everConnected) linkFailed(peer); }, 20000);
    pc.ontrack = (e) => {
      if (e.track.kind === 'video') attachVideo(id, e.track);
      else attachAudio(id, new MediaStream([e.track]));
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') { peer.everConnected = true; peer.linkFailed = false; }
      if (st === 'failed') linkFailed(peer);
      refreshPanel('people');
      if (st === 'failed' && me.id < id) {
        try { pc.restartIce(); } catch (e) { /* older browser */ }
        makeOffer(id, true);
      }
    };
    return pc;
  }

  function linkFailed(peer) {
    peer.linkFailed = true;
    refreshPanel('people');
    if (peer.warnedFail) return;
    peer.warnedFail = true;
    toast(`Can't connect voice and camera with ${peer.info.name}. One of your networks is blocking the direct connection.`, 6000);
  }
  const linkDown = (p) => !!(p.pc && (p.pc.connectionState === 'failed' || (p.linkFailed && !p.everConnected)));

  async function callPeer(id) {
    if (!window.RTCPeerConnection) return;
    const pc = getPC(id);
    if (!pc) return;
    const peer = peers.get(id);
    peer.transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    if (localTrack) await peer.transceiver.sender.replaceTrack(localTrack);
    peer.videoTx = pc.addTransceiver('video', { direction: 'sendrecv' }); // camera goes here when switched on
    if (localVideoTrack) await setVideoSender(peer.videoTx.sender, localVideoTrack);
    await makeOffer(id);
  }

  async function makeOffer(id, iceRestart) {
    const pc = getPC(id);
    if (!pc) return;
    try {
      const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      await pc.setLocalDescription(offer);
      send({ type: 'signal', to: id, data: { sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } } });
    } catch (e) { console.warn('offer failed', e); }
  }

  async function handleSignal(from, data) {
    if (!window.RTCPeerConnection) return;
    const peer = peers.get(from);
    if (!peer) return;
    const pc = getPC(from);
    try {
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          const tr = pc.getTransceivers().find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'audio');
          if (tr) {
            tr.direction = 'sendrecv';
            peer.transceiver = tr;
            if (localTrack) await tr.sender.replaceTrack(localTrack);
          }
          const vt = pc.getTransceivers().find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'video');
          if (vt) {
            vt.direction = 'sendrecv';
            peer.videoTx = vt;
            if (localVideoTrack) await setVideoSender(vt.sender, localVideoTrack);
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          send({ type: 'signal', to: from, data: { sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } } });
        }
        const queued = peer.pending.splice(0);
        for (const c of queued) await pc.addIceCandidate(c).catch(() => {});
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else peer.pending.push(data.candidate);
      }
    } catch (e) { console.warn('signal error', e); }
  }

  // ---------------- webcam ----------------
  // Off by default. Small and light: 320x240 at about 15 fps, capped at ~180 kbps per person.
  let localVideoTrack = null;
  me.cam = false;
  async function setVideoSender(sender, track) {
    try { await sender.replaceTrack(track); } catch (e) { return; }
    if (!track) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = 180000;
      params.encodings[0].maxFramerate = 15;
      await sender.setParameters(params);
    } catch (e) { /* not supported here; the camera still works */ }
  }
  async function startCamera() {
    if (localVideoTrack) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('This browser cannot share a camera here.', 3500); return false; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 20 }, facingMode: 'user' } });
    } catch (e) {
      toast(e && e.name === 'NotFoundError' ? 'No camera found on this device.' : 'Camera blocked. Allow it in your browser settings.', 4000);
      return false;
    }
    localVideoTrack = stream.getVideoTracks()[0];
    localVideoTrack.onended = () => { if (me.cam) setCamera(false); }; // camera unplugged or permission revoked
    for (const p of peers.values()) if (p.videoTx) setVideoSender(p.videoTx.sender, localVideoTrack);
    $('#selfVideo').srcObject = new MediaStream([localVideoTrack]);
    $('#selfVideo').play().catch(() => {});
    return true;
  }
  function stopCamera() {
    for (const p of peers.values()) if (p.videoTx) p.videoTx.sender.replaceTrack(null).catch(() => {});
    if (localVideoTrack) { localVideoTrack.onended = null; localVideoTrack.stop(); }
    localVideoTrack = null;
    $('#selfVideo').srcObject = null;
  }
  async function setCamera(on) {
    if (on && !(await startCamera())) on = false;
    if (!on) stopCamera();
    me.cam = on;
    send({ type: 'profile', cam: on });
    const b = $('#camBtn');
    b.classList.toggle('cam-on', on);
    b.classList.toggle('off', !on);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Turn camera off' : 'Turn camera on');
    $('#camLbl').textContent = on ? 'Cam on' : 'Camera';
    $('#selfCam').hidden = !on;
    if (scene.is('vr-mode')) vrToast(on ? 'Camera on' : 'Camera off', 1200);
  }
  $('#camBtn').addEventListener('click', () => setCamera(!me.cam));

  // Someone else's camera: a hidden <video> feeds a screen that floats above their avatar.
  function attachVideo(id, track) {
    const peer = peers.get(id);
    if (!peer) return;
    if (!peer.video) {
      // no autoplay attribute: some mobile browsers pause muted autoplay videos they think are off screen
      peer.video = el('video', { muted: '', playsinline: '' }, $('#videoBin'));
      peer.video.muted = true;
      peer.video.addEventListener('resize', () => sizeCamScreen(peer));
      peer.video.addEventListener('loadedmetadata', () => sizeCamScreen(peer));
    }
    peer.videoTrack = track;
    peer.video.srcObject = new MediaStream([track]);
    peer.video.play().catch(() => blockedAudio.add(peer.video));
    track.onunmute = () => updateCamScreen(peer);
    track.onmute = () => updateCamScreen(peer);
    buildCamScreen(peer);
    updateCamScreen(peer);
  }
  // Status cards shown on the screen until the first video frame arrives.
  const camCards = {};
  function camCard(kind) {
    if (camCards[kind]) return camCards[kind];
    const c = document.createElement('canvas');
    c.width = 256; c.height = 192;
    const g = c.getContext('2d');
    g.fillStyle = '#20252d'; g.fillRect(0, 0, 256, 192);
    g.fillStyle = kind === 'fail' ? '#ffb4a8' : '#d8dee6';
    g.textAlign = 'center'; g.font = '600 22px system-ui, sans-serif';
    if (kind === 'fail') { g.fillText("Camera can't", 128, 88); g.fillText('connect', 128, 116); }
    else { g.fillText('Camera', 128, 88); g.fillText('connecting...', 128, 116); }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    camCards[kind] = t;
    return t;
  }
  function buildCamScreen(peer) {
    if (peer.camMesh) return;
    const holder = peer.el.querySelector('.av-cam').object3D;
    // Also refreshed on our own timer below: VideoTexture alone waits on the browser's
    // video-frame callback, which can stop while a headset is in immersive VR.
    const tex = peer.video ? camTexture(peer.video) : null;
    const g = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#262b33', toneMapped: false }));
    frame.position.z = -0.002;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: camCard('wait'), toneMapped: false }));
    g.add(frame); g.add(screen);
    holder.add(g);
    peer.camMesh = { g, frame, screen, tex };
    sizeCamScreen(peer);
  }
  function camTexture(video) {
    const t = new THREE.VideoTexture(video);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  function camHasFrames(peer) {
    const v = peer.video, t = peer.videoTrack;
    return !!(v && t && t.readyState === 'live' && !t.muted && v.readyState >= 2 && v.videoWidth > 0);
  }
  // ~15 fps: copy each visible camera's latest frame, or show a status card while it connects.
  setInterval(() => {
    for (const p of peers.values()) {
      const m = p.camMesh;
      if (!m || !p.el.querySelector('.av-cam').object3D.visible) continue;
      if (m.tex && m.tex.image !== p.video) { m.tex.dispose(); m.tex = null; }
      if (!m.tex && p.video) m.tex = camTexture(p.video);
      if (p.video && p.video.paused && p.videoTrack) p.video.play().catch(() => {});
      let map;
      if (camHasFrames(p)) { map = m.tex; m.tex.needsUpdate = true; }
      else map = camCard(linkDown(p) ? 'fail' : 'wait');
      if (m.screen.material.map !== map) {
        m.screen.material.map = map; m.screen.material.needsUpdate = true;
        if (map === m.tex) sizeCamScreen(p);
      }
    }
  }, 66);
  function sizeCamScreen(peer) {
    if (!peer.camMesh) return;
    const v = peer.video;
    const aspect = v && v.videoWidth ? v.videoHeight / v.videoWidth : 0.75;
    const w = 0.56, h = w * aspect;
    peer.camMesh.screen.scale.set(w, h, 1);
    peer.camMesh.frame.scale.set(w + 0.025, h + 0.025, 1);
    peer.camH = h;
    placeCamScreen(peer);
  }
  function placeCamScreen(peer) {
    const tag = peer.el.querySelector('.av-tag');
    const camEl = peer.el.querySelector('.av-cam');
    if (!tag || !camEl) return;
    camEl.object3D.position.y = tag.object3D.position.y + 0.075 + (peer.camH || 0.42) / 2;
  }
  function updateCamScreen(peer) {
    const camEl = peer.el.querySelector('.av-cam');
    if (!camEl) return;
    // Shown whenever they have their camera on, so a stalled connection is visible as a
    // "connecting" card rather than nothing at all.
    if (peer.info.cam) buildCamScreen(peer);
    camEl.object3D.visible = !!(peer.info.cam && peer.camMesh);
  }

  function attachAudio(id, stream) {
    const peer = peers.get(id);
    if (!peer) return;
    if (!peer.audio) peer.audio = el('audio', { autoplay: '', playsinline: '' }, $('#audioBin'));
    peer.audio.srcObject = stream;
    peer.audio.play().catch(() => blockedAudio.add(peer.audio));
  }

  function updateVolumes(myPos) {
    for (const p of peers.values()) {
      const pos = p.el.object3D.position;
      const d = Math.hypot(pos.x - myPos.x, pos.z - myPos.z);
      // hide an avatar you are standing inside, so it doesn't block your view
      p.el.object3D.visible = d > 0.55 || Math.abs(pos.y - myPos.y) > 0.8;
      if (!p.audio) continue;
      try { p.audio.volume = d < 2.5 ? 1 : Math.max(0.15, 1 - (d - 2.5) / 14); } catch (e) { /* iOS */ }
    }
  }

  // Arrive at the hall entrance facing in. The spot is slightly random so people joining
  // together don't stand inside each other.
  function placeAtSpawn() {
    const rig = $('#rig').object3D;
    rig.position.set(+(Math.random() * 2.4 - 1.2).toFixed(2), 0, +(20.4 + Math.random() * 1.4).toFixed(2));
    rig.rotation.set(0, 0, 0);
  }

  // ---------------- the exhibition hall ----------------
  // A 48 x 48 m high bay modelled on the Kemper Hall high bay: sealed concrete floor, translucent
  // wall panels on the left, concrete block on the right, exposed maroon steel frame and roof
  // trusses, blue spiral ducts, high-bay lights, a lab window on the back wall and a large
  // overhead garage door on the front wall.
  // 15 booths: 5 along the left wall (1-5, front to back), 5 along the back wall (6-10, left to
  // right) and 5 along the right wall (11-15, back to front). Every booth holds one model on a
  // plinth, a PDF on its back wall and two more on stands. The middle of the hall is left open.
  const HALL = { half: 24, wallH: 12 };
  const C3D = { concrete: '#d4d8db', inlay: '#c7ccd0', plaster: '#f2f3f1', panel: '#f8f9f8', steel: '#8a929c', graphite: '#262b33', felt: '#dde1e4', blueprint: '#2f6fc4' };
  // Booths fill the bays between the wall columns (8 m apart); the corners limit the depth.
  const BOOTH_W = 7.2, BOOTH_D = 4.25, BOOTH_H = 3.4, SIDE_H = 2.8, PLINTH = { r: 1.2, h: 0.45, x: 2.15, z: 2.75 };
  const BOOTHS = [];
  [16, 8, 0, -8, -16].forEach((z) => BOOTHS.push({ n: BOOTHS.length + 1, x: -HALL.half + 0.12, z, ry: 90 }));
  [-16, -8, 0, 8, 16].forEach((x) => BOOTHS.push({ n: BOOTHS.length + 1, x, z: -HALL.half + 0.12, ry: 0 }));
  [-16, -8, 0, 8, 16].forEach((z) => BOOTHS.push({ n: BOOTHS.length + 1, x: HALL.half - 0.12, z, ry: -90 }));
  // Layout, seen from the entrance: the model on a pedestal on the right, the main PDF on the back
  // wall (a little left of centre, so the model doesn't hide it), and two PDF stands along the left
  // side, turned toward the entrance.
  const SLOT = {
    wall: { x: -0.5, z: 0.14, ry: 0, label: 'Back wall' }, // the first PDF hangs on the back wall, larger
    pdf1: { x: -2.75, z: 1.05, ry: 50, label: 'PDF 1' },
    pdf2: { x: -2.75, z: 2.75, ry: 70, label: 'PDF 2' },
    model: { x: PLINTH.x, z: PLINTH.z, y: PLINTH.h, ry: 0, label: 'Model' }
  };
  // Earlier booth layouts: anything still standing on an old spot is moved to its new one.
  const OLD_SLOTS = {
    model: [{ x: 0, z: 2.6 }, { x: 0, z: 2.55 }],
    wall: [{ x: 0, z: 0.14 }],
    pdf1: [{ x: -2.45, z: 1.55, ry: 30 }, { x: -2.25, z: 0.8, ry: 12 }],
    pdf2: [{ x: 2.45, z: 1.55, ry: -30 }, { x: 2.25, z: 0.8, ry: -12 }]
  };
  function onOldSpot(rec) {
    const d = rec.data, b = BOOTHS[d.booth - 1], olds = OLD_SLOTS[d.slot];
    if (!b || !olds || !d.p) return false;
    const a = THREE.MathUtils.degToRad(b.ry);
    return olds.some((o) => {
      const x = b.x + o.x * Math.cos(a) + o.z * Math.sin(a), z = b.z - o.x * Math.sin(a) + o.z * Math.cos(a);
      const ry = ((b.ry + (o.ry || 0)) % 360 + 360) % 360;
      const dry = Math.abs(((((d.ry || 0) - ry) % 360) + 540) % 360 - 180);
      return Math.hypot(d.p[0] - x, d.p[2] - z) < 0.03 && dry < 1;
    });
  }

  // Size and height of a PDF on the booth's back wall: as large as fits between the booth floor
  // and the sign (up to 1.5x), its lower edge 0.9 m above the floor so it can be read over a model.
  const WALL_PDF = { bottom: 0.9, maxW: 2.6, maxH: 2.25, maxS: 1.5 };
  function wallPdfFit(aspect) {
    const sc = +Math.min(WALL_PDF.maxS, WALL_PDF.maxW / PDF_W, WALL_PDF.maxH / (PDF_W * (aspect || 1.294))).toFixed(3);
    return { s: sc, y: +(WALL_PDF.bottom - PDF_BASE * sc).toFixed(3) };
  }
  // World position and rotation of a slot inside a booth (aspect: page height / width, for the wall).
  function slotPlacement(boothN, slot, aspect) {
    const b = BOOTHS[boothN - 1]; const sl = SLOT[slot];
    if (!b || !sl) return null;
    const a = THREE.MathUtils.degToRad(b.ry);
    const x = b.x + sl.x * Math.cos(a) + sl.z * Math.sin(a);
    const z = b.z - sl.x * Math.sin(a) + sl.z * Math.cos(a);
    const wf = slot === 'wall' ? wallPdfFit(aspect) : null;
    return { p: [+x.toFixed(3), wf ? wf.y : sl.y || 0, +z.toFixed(3)], ry: ((b.ry + sl.ry) % 360 + 360) % 360, s: slot === 'model' ? undefined : wf ? wf.s : 1 };
  }
  // What is in a booth right now: { model, wall, pdf1, pdf2 } (records or undefined)
  function boothContents(n) {
    const out = {};
    for (const rec of items.values()) if (rec.data.booth === n && rec.data.slot) out[rec.data.slot] = rec;
    return out;
  }
  const PDF_SLOTS = ['wall', 'pdf1', 'pdf2']; // back wall first, then the stands on either side
  function freeSlot(n, kind) {
    const c = boothContents(n);
    return (kind === 'pdf' ? PDF_SLOTS : ['model']).find((sl) => !c[sl]) || null;
  }
  function nearestBooth(filterFn) {
    const cam = scene.camera ? scene.camera.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
    let best = null, bd = Infinity;
    for (const b of BOOTHS) {
      if (filterFn && !filterFn(b)) continue;
      const d = Math.hypot(b.x - cam.x, b.z - cam.z);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }
  // Which booth an object belongs to (or null for free-standing objects and doorways).
  function exhibitOf(d) {
    if (!d || !d.booth || !BOOTHS[d.booth - 1]) return null;
    return { booth: BOOTHS[d.booth - 1], slot: d.slot };
  }
  // Scale that makes a model fit on its plinth (or null if it already fits).
  function fitPatchFor(rec) {
    if (rec.data.kind !== 'model' || !rec.size) return null;
    const foot = Math.max(rec.size.x, rec.size.z), hgt = rec.size.y;
    const s = Math.min(2.2 / foot, 2.7 / Math.max(hgt, 0.01)); // fits the pedestal, clear of the booth sign
    if (Math.abs(s - (rec.data.s || 1)) < 0.001) return null;
    return +s.toPrecision(4);
  }
  // Put an object back on its spot in its booth.
  function resetToSlot(id) {
    const rec = items.get(id);
    if (!rec || !rec.data.booth) return;
    const sp = slotPlacement(rec.data.booth, rec.data.slot, pdfAspect(rec));
    if (!sp) return;
    const patch = { p: sp.p, ry: sp.ry, rx: 0, rz: 0 };
    if (rec.data.kind === 'model') { const fit = fitPatchFor(rec); if (fit) patch.s = fit; }
    else if (sp.s) patch.s = sp.s;
    itemPatch(id, patch);
  }

  // Booth signs show the booth number and what is on display; the "+ Add file" sign shows
  // only while the booth still has room.
  function updateBoothLabels() {
    for (const b of BOOTHS) {
      if (!b.label) continue;
      const c = boothContents(b.n);
      const main = c.model || c.wall || c.pdf1 || c.pdf2;
      const text = main ? `${b.n}  ${font3d(itemTitle(main.data)).toUpperCase().slice(0, 26)}` : `BOOTH ${b.n}`;
      if (b.labelText !== text) { b.label.setAttribute('text', { value: text }); b.labelText = text; }
      if (b.plaque) {
        const needModel = !c.model, needPdf = !c.wall || !c.pdf1 || !c.pdf2;
        const label = needModel && needPdf ? '+ Add model or PDF' : needModel ? '+ Add model' : needPdf ? '+ Add PDF' : '';
        const show = !!label;
        if (b.plaqueText !== label) {
          b.plaqueText = label;
          b.plaque.setAttribute('visible', show);
          b.plaque.classList.toggle('clickable', show);
          if (show) setBtnLabel(b.plaque, label);
          refreshRaycasters();
        }
      }
    }
  }

  function buildVenue() {
    const root = $('#venue');
    if (!root || root.children.length || root.__built) return;
    root.__built = true;
    const L = window.VSNLook;
    const H = HALL.half, WH = HALL.wallH;
    // Decoration is plain three.js (fast); only surfaces you can click are A-Frame entities.
    const deco = new THREE.Group();
    root.object3D.add(deco);
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const planeGeo = new THREE.PlaneGeometry(1, 1);
    const add = (geo, mat, pos, scale, rot, cast, receive, parent) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(pos[0], pos[1], pos[2]);
      if (scale) m.scale.set(scale[0], scale[1], scale[2]);
      if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
      m.castShadow = !!cast; m.receiveShadow = !!receive;
      (parent || deco).add(m);
      return m;
    };
    const floorDecal = (canvasEl, x, z, w, d, rotY, opacity, y, parent) =>
      add(planeGeo, L.decal(canvasEl, opacity), [x, y || 0.012, z], [w, d, 1], [-Math.PI / 2, 0, rotY || 0], false, false, parent);
    // An interactive surface: an A-Frame entity (so it can be clicked and pinned) holding our own
    // textured mesh. Using a plain entity keeps A-Frame from replacing the material.
    const surface = (parent, pos, w, h, d, mat, cls, cast, geo, rotY) => {
      const e = el('a-entity', { position: pos }, parent);
      if (rotY) e.setAttribute('rotation', `0 ${rotY} 0`);
      if (cls) e.className = cls;
      const mesh = new THREE.Mesh(geo || boxGeo, mat);
      if (!geo) mesh.scale.set(w, h, d);
      mesh.castShadow = !!cast; mesh.receiveShadow = true;
      e.setObject3D('mesh', mesh);
      return e;
    };
    const txt = (parent, pos, value, width, color, wrap, rotY) => {
      const t = el('a-entity', { position: pos }, parent);
      if (rotY) t.setAttribute('rotation', `0 ${rotY} 0`);
      t.setAttribute('text', { value, align: 'center', color: color || '#ffffff', width, wrapCount: wrap || 24 });
      return t;
    };

    // materials
    const M = {
      graphite: L.std({ color: C3D.graphite, roughness: 0.45, metalness: 0.1 }),
      steel: L.std({ color: '#9aa2ab', roughness: 0.32, metalness: 0.85 }),
      oak: L.std({ map: L.tex(L.T.oak(), BOOTH_W / 2.2, BOOTH_D / 2.2), roughness: 0.48 }),
      boothWall: L.std({ map: L.tex(L.T.boothWall()), emissiveMap: L.tex(L.T.boothGlow()), emissive: new THREE.Color('#fff6e8'), emissiveIntensity: 0.62, roughness: 0.9 }),
      side: L.std({ color: '#f1f2f1', roughness: 0.85, emissive: new THREE.Color('#eceeed'), emissiveIntensity: 0.3 }),
      blue: new THREE.MeshBasicMaterial({ color: C3D.blueprint, toneMapped: false }),
      led: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }),
      white: L.std({ color: '#f7f7f6', roughness: 0.22, metalness: 0 })
    };

    // ---- the high bay ----
    // Kept deliberately light for standalone headsets: about a dozen materials, a few hundred
    // simple boxes, no see-through (alpha-tested) surfaces and no thin lattice members.
    // Plane whose texture tiles every tw x th metres (so one material serves every wall).
    const tiledGeo = (w, h, tw, th, u0, v0) => {
      const g = new THREE.PlaneGeometry(w, h);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (u0 || 0) + uv.getX(i) * w / tw, (v0 || 0) + uv.getY(i) * h / th);
      return g;
    };
    // A straight member from point a to point b (square section t, no end faces).
    const X_AXIS = new THREE.Vector3(1, 0, 0);
    const barGeo = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'uv']) barGeo.setAttribute(k, boxGeo.attributes[k]);
    barGeo.setIndex(new THREE.BufferAttribute(boxGeo.index.array.slice(12), 1));
    const bar = (mat, a, b, t, parent) => {
      const A = new THREE.Vector3(a[0], a[1], a[2]), B = new THREE.Vector3(b[0], b[1], b[2]);
      const d = B.clone().sub(A);
      const m = new THREE.Mesh(barGeo, mat);
      m.position.copy(A).add(B).multiplyScalar(0.5);
      m.scale.set(d.length(), t, t);
      m.quaternion.setFromUnitVectors(X_AXIS, d.normalize());
      (parent || deco).add(m);
      return m;
    };
    const K = {
      floor: L.std({ map: L.tex(L.T.shopConcrete()), roughness: 0.38, metalness: 0 }),
      // matte block walls: diffuse-only lighting is cheaper and looks the same
      cmu: new THREE.MeshLambertMaterial({ map: L.tex(L.T.cmu()), emissive: new THREE.Color('#e9e8e3'), emissiveIntensity: 0.24, side: THREE.DoubleSide }),
      // daylight glowing through the panels, and the roof deck high overhead: flat-lit
      poly: new THREE.MeshBasicMaterial({ map: L.tex(L.T.polycarb()), color: '#f4f6f7', side: THREE.DoubleSide }),
      deck: new THREE.MeshBasicMaterial({ map: L.tex(L.T.deck()), color: '#c9cdd1', side: THREE.DoubleSide }),
      frame: new THREE.MeshLambertMaterial({ color: '#7f2f28' }),
      duct: new THREE.MeshLambertMaterial({ map: L.tex(L.T.duct()) }),
      navy: new THREE.MeshLambertMaterial({ color: '#2a3245' }),
      lab: new THREE.MeshBasicMaterial({ map: L.tex(L.T.labWindow()), color: '#e4e4e4', toneMapped: false }),
      door: new THREE.MeshLambertMaterial({ map: L.tex(L.T.garageDoor()), emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.12, side: THREE.DoubleSide })
    };

    // sealed concrete floor (6 m pours)
    add(tiledGeo(2 * H, 2 * H, 6, 6), K.floor, [0, 0.004, 0], null, [-Math.PI / 2, 0, 0], false, true);

    // Each wall is built in its own frame: local x runs along the wall, local +z points into the hall.
    const wallFrame = (x, z, rotY) => { const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rotY; deco.add(g); return g; };
    const WL = wallFrame(-H, 0, Math.PI / 2), WR = wallFrame(H, 0, -Math.PI / 2), WB = wallFrame(0, -H, 0), WF = wallFrame(0, H, Math.PI);
    const skin = (g, mat, x0, x1, y0, y1, tw, th) =>
      add(tiledGeo(x1 - x0, y1 - y0, tw, th, x0 / tw, y0 / th), mat, [(x0 + x1) / 2, (y0 + y1) / 2, 0], null, null, false, true, g);
    const DW = 10, DH = 7.6; // garage door
    skin(WL, K.cmu, -H, H, 0, 1.2, 3.2, 3.2);            // block base, translucent panels above
    skin(WL, K.poly, -H, H, 1.2, WH, 2.4, 2.4);
    skin(WR, K.cmu, -H, H, 0, WH, 3.2, 3.2);             // block wall
    skin(WB, K.cmu, -H, H, 0, 8.4, 3.2, 3.2);            // block wall with a translucent clerestory
    skin(WB, K.poly, -H, H, 8.4, WH, 2.4, 2.4);
    skin(WF, K.cmu, -H, -DW / 2, 0, 9, 3.2, 3.2);        // garage door wall
    skin(WF, K.cmu, DW / 2, H, 0, 9, 3.2, 3.2);
    skin(WF, K.cmu, -DW / 2, DW / 2, DH, 9, 3.2, 3.2);
    skin(WF, K.poly, -H, H, 9, WH, 2.4, 2.4);
    const ao = L.T.aoStrip();
    floorDecal(ao, 0, -H + 0.65, 2 * H, 1.2, 0);
    floorDecal(ao, -H + 0.65, 0, 2 * H, 1.2, Math.PI / 2);
    floorDecal(ao, H - 0.65, 0, 2 * H, 1.2, -Math.PI / 2);
    floorDecal(ao, 0, H - 0.65, 2 * H, 1.2, Math.PI);

    // roof: corrugated deck, deep girders on the column lines and slim joists between them
    // (solid members, not lattices)
    add(tiledGeo(2 * H, 2 * H, 0.3, 4), K.deck, [0, WH, 0], null, [Math.PI / 2, 0, 0]);
    const GIRDERS = [-20, -12, -4, 4, 12, 20];
    for (const z of GIRDERS) add(boxGeo, K.frame, [0, WH - 0.5, z], [2 * H, 0.9, 0.22]);
    for (let z = -22; z <= 22; z += 2) if (!GIRDERS.includes(z)) add(boxGeo, K.frame, [0, WH - 0.2, z], [2 * H, 0.35, 0.07]);

    // maroon steel frame on the walls: columns, a girt and diagonal bracing
    const COLS = [-20, -12, -4, 4, 12, 20];
    const column = (g, x) => add(boxGeo, K.frame, [x, WH / 2, 0.2], [0.32, WH, 0.32], null, false, false, g);
    for (const g of [WL, WR, WB]) COLS.forEach((x) => column(g, x));
    [-20, -12, 12, 20, -(DW / 2 + 0.2), DW / 2 + 0.2].forEach((x) => column(WF, x));
    const BR0 = 4.4, BR1 = WH - 1.0;
    for (const g of [WL, WR, WB]) add(boxGeo, K.frame, [0, BR0, 0.24], [2 * H, 0.2, 0.14], null, false, false, g);
    const xBay = (g, x0, x1, y0, y1) => { bar(K.frame, [x0, y0, 0.24], [x1, y1, 0.24], 0.13, g); bar(K.frame, [x0, y1, 0.24], [x1, y0, 0.24], 0.13, g); };
    for (const [a, b] of [[-20, -12], [-4, 4], [12, 20]]) xBay(WL, a, b, BR0, BR1);
    [[-20, -12], [-4, 4], [12, 20]].forEach(([a, b], i) => bar(K.frame, [a, i % 2 ? BR1 : BR0, 0.24], [b, i % 2 ? BR0 : BR1, 0.24], 0.13, WR));
    xBay(WF, -20, -12, 3.2, 8.9); xBay(WF, 12, 20, 3.2, 8.9);

    // blue spiral ducts along both sides
    const ductGeo = (len) => {
      const g = new THREE.CylinderGeometry(0.5, 0.5, len, 12, 1, true);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * len / 1.2);
      return g;
    };
    for (const x of [-17.5, 17.5]) add(ductGeo(47.6), K.duct, [x, 9.5, 0], null, [Math.PI / 2, 0, 0]);

    // high-bay lights, one every 8 m
    const lampDome = new THREE.CylinderGeometry(0.16, 0.3, 0.24, 12, 1, true);
    const lampFace = new THREE.CircleGeometry(0.29, 12);
    for (let x = -16; x <= 16; x += 8) for (let z = -16; z <= 16; z += 8) {
      add(lampDome, M.steel, [x, 9.3, z]);
      add(lampFace, M.led, [x, 9.19, z], null, [Math.PI / 2, 0, 0]);
      add(boxGeo, M.graphite, [x, (9.42 + WH - 0.4) / 2, z], [0.015, WH - 0.4 - 9.42, 0.015]);
    }

    // back wall: the lab on the mezzanine looks out over the bay through a long window
    // (layers sit several centimetres apart so they never flicker against each other at a distance)
    add(boxGeo, K.navy, [5, 7.3, 0.35], [12.4, 4.6, 0.7], null, false, true, WB);
    add(planeGeo, K.lab, [5, 7.35, 0.76], [10.4, 2.6, 1], null, false, false, WB);
    for (let k = 0; k <= 4; k++) add(boxGeo, M.graphite, [-0.2 + k * 2.6, 7.35, 0.8], [0.06, 2.66, 0.05], null, false, false, WB);
    add(boxGeo, M.graphite, [5, 8.68, 0.8], [10.5, 0.06, 0.05], null, false, false, WB);
    add(boxGeo, M.graphite, [5, 6.02, 0.8], [10.5, 0.06, 0.05], null, false, false, WB);
    // room name on the panel under the window
    const title = el('a-entity', { id: 'roomTitle3d', position: `5 5.45 ${-H + 0.72}` }, root);
    title.setAttribute('text', { value: 'HIGH BAY', align: 'center', color: '#ffffff', width: 9, wrapCount: 34 });

    // front wall: large sectional garage door under a steel header
    add(planeGeo, K.door, [0, DH / 2, 0.05], [DW, DH, 1], null, false, true, WF);
    add(boxGeo, K.frame, [0, DH + 0.2, 0.22], [DW + 0.7, 0.4, 0.32], null, false, false, WF);

    // booths: oak floor, lit back wall, side panels, sign, three track lights, a plinth for the
    // model, and a "+ Add file" sign at the entrance of the booth
    const trackHeads = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.065, 0.16, 12), M.graphite, BOOTHS.length * 3);
    const tmp = new THREE.Object3D();
    const plinthGeo = new THREE.CylinderGeometry(PLINTH.r, PLINTH.r, PLINTH.h, 40);
    const ringGeo = new THREE.TorusGeometry(PLINTH.r, 0.016, 4, 48);
    const aoM = L.decal(ao, 0.9);
    // Side walls of every booth: one merged mesh you can pin sticky notes on (one draw call).
    const sideGroup = new THREE.Group();
    BOOTHS.forEach((b, i) => {
      const g = el('a-entity', { position: `${b.x} 0 ${b.z}`, rotation: `0 ${b.ry} 0`, class: 'booth' }, root);
      g.dataset.booth = String(b.n);
      const gd = new THREE.Group();
      gd.position.set(b.x, 0, b.z); gd.rotation.y = THREE.MathUtils.degToRad(b.ry);
      deco.add(gd);
      const put = (geo, mat, pos, scale, rot, cast, receive) => add(geo, mat, pos, scale, rot, cast, receive, gd);
      surface(g, `0 ${BOOTH_H / 2} 0.05`, BOOTH_W, BOOTH_H, 0.1, M.boothWall, 'clickable pinnable', true);
      put(boxGeo, M.graphite, [0, BOOTH_H + 0.32, 0.1], [BOOTH_W + 0.2, 0.5, 0.18], null, true);
      put(boxGeo, M.blue, [0, BOOTH_H + 0.06, 0.2], [BOOTH_W + 0.2, 0.035, 0.012]);
      b.label = txt(g, `0 ${BOOTH_H + 0.32} 0.2`, `BOOTH ${b.n}`, BOOTH_W - 0.6, '#ffffff', 30);
      b.labelText = `BOOTH ${b.n}`;
      const gs = new THREE.Group();
      gs.position.copy(gd.position); gs.rotation.copy(gd.rotation);
      sideGroup.add(gs);
      for (const sx of [-BOOTH_W / 2, BOOTH_W / 2]) add(boxGeo, M.side, [sx, SIDE_H / 2, BOOTH_D / 2], [0.06, SIDE_H, BOOTH_D], null, true, true, gs);
      put(planeGeo, M.oak, [0, 0.01, BOOTH_D / 2], [BOOTH_W - 0.05, BOOTH_D, 1], [-Math.PI / 2, 0, 0], false, true);
      put(planeGeo, aoM, [0, 0.014, 0.4], [BOOTH_W - 0.1, 0.6, 1], [-Math.PI / 2, 0, 0]);
      // plinth for the model (you can step onto it)
      const pl = surface(g, `${PLINTH.x} ${PLINTH.h / 2} ${PLINTH.z}`, 0, 0, 0, M.white, 'clickable floor', true, plinthGeo);
      pl.addEventListener('click', onFloorClick);
      put(ringGeo, M.blue, [PLINTH.x, PLINTH.h, PLINTH.z], null, [Math.PI / 2, 0, 0]);
      floorDecal(L.T.contact(), PLINTH.x, PLINTH.z, 3.4, 3.4, 0, 0.6, 0.013, gd);
      [-2.4, 0, 2.4].forEach((tx, k) => {
        tmp.position.set(tx, BOOTH_H, 0.38); tmp.rotation.set(-0.5, 0, 0); tmp.updateMatrix();
        const m4 = new THREE.Matrix4().multiplyMatrices(new THREE.Matrix4().compose(gd.position, gd.quaternion, new THREE.Vector3(1, 1, 1)), tmp.matrix);
        trackHeads.setMatrixAt(i * 3 + k, m4);
      });
      // "+ Add file" sign on a slim post at the booth entrance
      put(boxGeo, M.steel, [BOOTH_W / 2 - 0.45, 0.55, BOOTH_D - 0.15], [0.04, 1.1, 0.04], null, true);
      b.plaque = vrButton(g, '+ Add model or PDF', BOOTH_W / 2 - 0.45, 1.18, 0.86, 0.17, () => openUploadForBooth(b.n),
        { color: '#2f6fc4', hover: '#4d8fe0', charSize: 0.05 });
      b.plaque.setAttribute('position', `${BOOTH_W / 2 - 0.45} 1.18 ${BOOTH_D - 0.12}`);
      b.plaqueText = '+ Add model or PDF';
      // Form sign (Google or Microsoft Forms) on a matching post on the other side of the entrance
      put(boxGeo, M.steel, [-(BOOTH_W / 2 - 0.45), 0.55, BOOTH_D - 0.15], [0.04, 1.1, 0.04], null, true);
      b.group = g;
    });
    trackHeads.instanceMatrix.needsUpdate = true;
    deco.add(trackHeads);
    L.mergeStatic(deco);
    L.mergeStatic(sideGroup);
    const sides = el('a-entity', { class: 'clickable pinnable booth-sides' }, root);
    sides.setObject3D('mesh', sideGroup); // after merging, so every mesh knows its entity
    updateBoothLabels();
    renderBoothLinks();
  }

  // ---------------- booth form links (Google Forms and Microsoft Forms) ----------------
  const MS_FORMS = ['forms.office.com', 'forms.cloud.microsoft', 'forms.microsoft.com', 'forms.office365.us'];
  const isFormUrl = (v) => {
    let t = String(v || '').trim();
    if (!t) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) t = 'https://' + t;
    let u;
    try { u = new URL(t); } catch (e) { return null; }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    return h === 'forms.gle' || h === 'forms.google.com' || (h === 'docs.google.com' && /^\/(a\/[^/]+\/)?forms\//.test(u.pathname)) || MS_FORMS.includes(h) ? 'https://' + u.href.slice(u.protocol.length + 2) : null;
  };
  // {booth} in a pre-filled link becomes the booth number, so one form can serve every booth.
  const formHref = (n) => { const l = boothLinks.get(n); return l ? l.url.replace(/\{booth\}|%7Bbooth%7D/gi, String(n)) : null; };
  const canEditLink = (l) => !l || l.mine || roomInfo.mine || me.isAdmin;
  function renderBoothLinks() {
    for (const b of BOOTHS) {
      if (!b.group) continue;
      const l = boothLinks.get(b.n);
      const key = l ? 'L' + l.label : 'empty';
      if (b.formKey === key) continue;
      b.formKey = key;
      if (b.formSign) b.formSign.remove();
      const x = -(BOOTH_W / 2 - 0.45);
      b.formSign = l
        ? vrButton(b.group, `${font3d(l.label).slice(0, 22)}\nOpen form >`, x, 0, 0.86, 0.24, () => openBoothForm(b.n), { color: '#1f7a5a', hover: '#2aa077', charSize: 0.042 })
        : vrButton(b.group, '+ Form link', x, 0, 0.6, 0.12, () => openBoothForm(b.n), { color: '#4a515c', hover: '#2f6fc4', charSize: 0.04 });
      b.formSign.setAttribute('position', `${x} ${l ? 1.22 : 1.16} ${BOOTH_D - 0.12}`);
    }
    refreshPointersSoon();
  }
  function openFormTab(n) {
    const href = formHref(n);
    if (!href) return false;
    const w = window.open(href, '_blank');
    if (w) { try { w.opener = null; } catch (e) { /* cross-origin */ } }
    return !!w;
  }
  let boothFormN = null;
  function openBoothForm(n) {
    if (scene.is('vr-mode')) return openVrBoothForm(n);
    ['#adjust', '#section', '#detail', '#composer', '#itemMenu'].forEach((sel) => { if (!$(sel).hidden) closeSheet(sel); });
    boothFormN = n;
    showBoothForm(n, !boothLinks.get(n));
    openSheet('#boothForm');
    if (!boothLinks.get(n)) setTimeout(() => $('#bfUrl').focus(), 50);
  }
  function showBoothForm(n, edit) {
    const l = boothLinks.get(n);
    const owner = roomInfo.mine || me.isAdmin;
    $('#bfTitle').textContent = `Booth ${n} form`;
    $('#bfMeta').textContent = l ? `Added by ${l.author}` : 'No form link yet';
    $('#bfView').hidden = !!edit || !l;
    $('#bfEditBox').hidden = !edit && !!l;
    $('#bfMsg').textContent = '';
    if (l && !edit) {
      $('#bfLabel').textContent = l.label;
      let host = ''; try { host = new URL(l.url).hostname; } catch (e) { /* ignore */ }
      $('#bfHost').textContent = host;
      $('#bfManage').hidden = !canEditLink(l);
      $('#bfHint').textContent = canEditLink(l) ? '' : 'Only the person who added this link, the room creator, or the admin can change it.';
    }
    if (edit || !l) {
      $('#bfUrl').value = l ? l.url : '';
      $('#bfName').value = l ? l.label : '';
      $('#bfAllWrap').hidden = !owner;
      $('#bfAll').checked = false;
      $('#bfCancel').textContent = l ? 'Back' : 'Cancel';
      if (!canEditLink(l)) { $('#bfMsg').textContent = 'Only the person who added this link, the room creator, or the admin can change it.'; }
    }
  }
  $('#bfOpen').addEventListener('click', () => { if (!openFormTab(boothFormN)) toast('Your browser blocked the new tab. Allow pop-ups for this site and try again.', 4000); });
  $('#bfEdit').addEventListener('click', () => showBoothForm(boothFormN, true));
  $('#bfRemove').addEventListener('click', () => {
    if (!confirm(`Remove the form link from booth ${boothFormN}?`)) return;
    send({ type: 'booth-link', booth: boothFormN, url: null });
    closeSheet('#boothForm');
  });
  $('#bfCancel').addEventListener('click', () => { if (boothLinks.get(boothFormN)) showBoothForm(boothFormN); else closeSheet('#boothForm'); });
  $('#boothFormForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = isFormUrl($('#bfUrl').value);
    if (!url) { $('#bfMsg').textContent = 'That is not a Google Forms or Microsoft Forms link. Google Forms: press Send, choose the link tab and copy it. Microsoft Forms: press Collect responses (or Share) and copy the link.'; return; }
    const all = !$('#bfAllWrap').hidden && $('#bfAll').checked;
    if (all && [...boothLinks.keys()].some((k) => k !== boothFormN) && !confirm('Replace the form link on every booth with this one?')) return;
    send({ type: 'booth-link', booth: boothFormN, url, label: $('#bfName').value.trim(), all: all || undefined });
    closeSheet('#boothForm');
  });

  // Tap / click / aim at the floor or a plinth to walk there.
  function onFloorClick(e) {
    if (fromDrag(e)) return;
    if (TOUCH_UI && !scene.is('vr-mode')) return; // phones and tablets move with the sticks
    const hit = e.detail && e.detail.intersection;
    if (hit) $('#rig').components['rig-move'].glideTo(hit.point.x, hit.point.z, hit.point.y);
  }

  function openUploadForBooth(n) {
    if (scene.is('vr-mode')) return vrToast('Take off the headset to upload files (or use a phone or computer).', 3000);
    openUpload({ booth: n });
  }
  // ---------------- shared objects: models & PDFs ----------------
  const PDF_W = 1.6;   // panel width in metres at scale 1
  const PDF_BASE = 0.55; // height of the panel's lower edge

  function itemTitle(it) { return it.name || (it.kind === 'pdf' ? 'Document' : 'Model'); }

  function addItem(it) {
    if (items.has(it.id)) { updateItem(it); return; }
    const root = el('a-entity', { class: 'item' }, $('#items'));
    const inner = el('a-entity', { class: 'item-inner' }, root);
    const rec = { data: { ...it }, root, inner, content: null, size: null, pages: 0, doc: null, textures: new Map(), renderToken: 0 };
    items.set(it.id, rec);
    applyItemTransform(rec);

    if (it.kind === 'model') {
      const content = el('a-entity', { class: 'clickable item-surface' }, inner);
      rec.content = content;
      content.addEventListener('model-loaded', () => onModelLoaded(rec));
      content.addEventListener('model-error', () => toast(`Could not load "${itemTitle(it)}".`, 5000));
      if (it.fmt === 'obj') content.setAttribute('obj-model', { obj: `url(${it.url})` });
      else content.setAttribute('gltf-model', `url(${it.url})`);
      content.addEventListener('click', (e) => onSurfaceClick(e, it.id));
    } else if (it.kind === 'portal') {
      buildPortal(rec);
    } else {
      buildPdfPanel(rec);
    }
    updateBoothLabels();
    refreshPanel('objects');
  }

  // A new file for an existing object: rebuild it in place and keep its sticky notes.
  function replaceItem(it) {
    const cur = items.get(it.id);
    if (cur && cur.data.url === it.url) { updateItem(it); return; } // already showing this file
    const keep = [...notes.values()].filter((n) => n.data.on === it.id).map((n) => n.data);
    const keepProps = [...props.values()].filter((pr) => pr.data.on === it.id).map((pr) => pr.data);
    const wasMenu = menuItemId === it.id;
    removeItem(it.id);
    addItem(it);
    keep.forEach(addNote);
    keepProps.forEach(addProp);
    if (wasMenu) closeItemMenu();
  }

  function applyItemTransform(rec) {
    const d = rec.data;
    rec.root.object3D.position.fromArray(d.p);
    const D2R = THREE.MathUtils.degToRad;
    rec.root.object3D.rotation.set(D2R(d.rx || 0), D2R(d.ry || 0), D2R(d.rz || 0), 'YXZ'); // tilt only from grabbing in VR
    rec.inner.object3D.scale.setScalar(d.s || 1);
    for (const n of notes.values()) if (n.data.on === d.id) n.el.object3D.scale.setScalar(1 / (d.s || 1));
    if (rec.cut) updateCutWorld(rec);
    if (rec.cull) { rec.cull.stale = true; drawDirty = true; }
    if (d.kind === 'pdf') syncPdfStand(rec);
    if (window.VSNLook) VSNLook.refreshShadows();
  }

  function updateItem(patch) {
    const rec = items.get(patch.id);
    if (!rec) return;
    const pageChanged = patch.page != null && patch.page !== rec.data.page;
    const cutChanged = patch.cut !== undefined && JSON.stringify(patch.cut) !== JSON.stringify(rec.data.cut || null);
    const animChanged = patch.anim !== undefined && JSON.stringify(patch.anim) !== JSON.stringify(rec.data.anim || null);
    Object.assign(rec.data, patch);
    applyItemTransform(rec);
    if (cutChanged) { applyCut(rec); if (sectionId === patch.id) syncSectionUI(); }
    if (animChanged) applyAnim(rec);
    if (rec.data.kind === 'pdf' && pageChanged) { showPdfPage(rec); updatePdfNoteVisibility(rec); }
    updateBoothLabels();
    if (adjustId === patch.id) { syncAdjustUI(); refreshSelection(); }
    refreshPanel('objects');
  }

  function removeItem(id) {
    const rec = items.get(id);
    if (!rec) return;
    for (const [nid, n] of [...notes]) if (n.data.on === id) removeNote(nid);
    for (const [pid, pr] of [...props]) if (pr.data.on === id) removeProp(pid);
    clearCut(rec);
    if (sectionId === id) { if (!$('#section').hidden) { $('#section').hidden = true; syncSheetState(); } closeSection(); }
    rec.textures.forEach((t) => t.dispose());
    if (rec.doc) rec.doc.destroy().catch(() => {});
    if (rec.root.parentNode) rec.root.parentNode.removeChild(rec.root);
    items.delete(id);
    if (menuItemId === id) closeItemMenu();
    if (adjustId === id) { if (!$('#adjust').hidden) $('#adjust').hidden = true; closeAdjust(); }
    if (selection && selection.id === id) selectItem(null);
    if (window.VSNLook) VSNLook.refreshShadows();
    updateBoothLabels();
    refreshPanel('objects');
  }

  function castShadow(e, receive) {
    if (!window.VSNLook) return;
    const apply = () => { const m = e.getObject3D('mesh'); if (!m) return false; VSNLook.shadows(m, true, !!receive); return true; };
    if (!apply()) e.addEventListener('object3dset', apply);
  }

  function refreshRaycasters() {
    document.querySelectorAll('[raycaster]').forEach((r) => {
      const c = r.components && r.components.raycaster;
      if (c) try { c.refreshObjects(); } catch (e) { /* not ready */ }
    });
    const sc = scene.components && scene.components.raycaster;
    if (sc) try { sc.refreshObjects(); } catch (e) { /* not ready */ }
  }

  // Re-centre a model so its footprint centre sits on the item origin and its base on the floor.
  // Exported Revit models often sit far from the origin, at survey coordinates.
  // ---------------- making heavy models light ----------------
  // Revit exports usually come in as thousands of separate objects (every mullion, panel and
  // fitting), and each one costs a draw call every frame, which is what slows headsets down. When a
  // model has many objects and does not animate, the ones that share a material are merged into one
  // mesh: a typical export drops from thousands of draw calls to a few dozen, and looks the same.
  const MERGE_OVER = 24; // models with more objects than this are merged
  function mergeModel(root) {
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const groups = new Map();
    let before = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      before++;
      const g = o.geometry, m = o.material;
      if (o.isSkinnedMesh || o.isInstancedMesh || Array.isArray(m) || !m || !g || !g.attributes.position) return;
      if ((g.morphAttributes && Object.keys(g.morphAttributes).length) || (g.groups && g.groups.length > 1)) return;
      const names = Object.keys(g.attributes).sort();
      const key = `${m.uuid}|${names.map((nm) => nm + g.attributes[nm].itemSize).join(',')}`;
      if (!groups.has(key)) groups.set(key, { mat: m, names, list: [] });
      groups.get(key).list.push({ o, mtx: new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld) });
    });
    if (before <= MERGE_OVER) return null;
    const users = new Map(); // geometry -> meshes still using it
    root.traverse((o) => { if (o.isMesh && o.geometry) users.set(o.geometry, (users.get(o.geometry) || 0) + 1); });
    const v = new THREE.Vector3(), v4 = new THREE.Vector4(), nm3 = new THREE.Matrix3();
    let merged = 0;
    for (const grp of groups.values()) {
      if (grp.list.length < 2) continue;
      let verts = 0, idx = 0;
      for (const { o } of grp.list) { const g = o.geometry; verts += g.attributes.position.count; idx += g.index ? g.index.count : g.attributes.position.count; }
      const out = {};
      for (const nm of grp.names) out[nm] = new Float32Array(verts * grp.list[0].o.geometry.attributes[nm].itemSize);
      const index = verts > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
      let vo = 0, io = 0;
      for (const { o, mtx } of grp.list) {
        const g = o.geometry, P = g.attributes.position, count = P.count;
        nm3.getNormalMatrix(mtx);
        for (const nm of grp.names) {
          const A = g.attributes[nm], sz = A.itemSize, dst = out[nm];
          for (let i = 0; i < count; i++) {
            const d = (vo + i) * sz;
            if (nm === 'position') { v.fromBufferAttribute(A, i).applyMatrix4(mtx); dst[d] = v.x; dst[d + 1] = v.y; dst[d + 2] = v.z; }
            else if (nm === 'normal') { v.fromBufferAttribute(A, i).applyMatrix3(nm3).normalize(); dst[d] = v.x; dst[d + 1] = v.y; dst[d + 2] = v.z; }
            else if (nm === 'tangent') { v4.fromBufferAttribute(A, i); v.set(v4.x, v4.y, v4.z).transformDirection(mtx); dst[d] = v.x; dst[d + 1] = v.y; dst[d + 2] = v.z; dst[d + 3] = v4.w; }
            else { dst[d] = A.getX(i); if (sz > 1) dst[d + 1] = A.getY(i); if (sz > 2) dst[d + 2] = A.getZ(i); if (sz > 3) dst[d + 3] = A.getW(i); }
          }
        }
        const flip = mtx.determinant() < 0; // mirrored objects: keep their faces pointing outward
        const tri = (a, b, c) => { index[io++] = a + vo; if (flip) { index[io++] = c + vo; index[io++] = b + vo; } else { index[io++] = b + vo; index[io++] = c + vo; } };
        if (g.index) { const a = g.index.array; for (let i = 0; i + 2 < a.length; i += 3) tri(a[i], a[i + 1], a[i + 2]); }
        else for (let i = 0; i + 2 < count; i += 3) tri(i, i + 1, i + 2);
        vo += count;
      }
      const geo = new THREE.BufferGeometry();
      for (const nm of grp.names) geo.setAttribute(nm, new THREE.BufferAttribute(out[nm], grp.list[0].o.geometry.attributes[nm].itemSize));
      geo.setIndex(new THREE.BufferAttribute(index.subarray(0, io), 1));
      geo.computeBoundingBox(); geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, grp.mat);
      mesh.name = grp.mat.name || 'merged';
      mesh.renderOrder = grp.list[0].o.renderOrder;
      root.add(mesh);
      for (const { o } of grp.list) {
        if (o.parent) o.parent.remove(o);
        const n = (users.get(o.geometry) || 1) - 1;
        users.set(o.geometry, n);
        if (n === 0) o.geometry.dispose();
      }
      merged++;
    }
    let after = 0;
    root.traverse((o) => { if (o.isMesh) after++; });
    return { before, after, groups: merged };
  }
  // Pointing at a model (laser, mouse, gaze) tests a ray against its triangles every frame. A
  // merged model can have 100,000+ triangles in one mesh, which is slow on a headset when you
  // point straight at it, so each big mesh gets a spatial index (three-mesh-bvh) and ray tests
  // only look at the few triangles near the ray.
  function indexForRays(root) {
    const lib = window.MeshBVHLib;
    if (!lib) return 0;
    let n = 0;
    root.traverse((o) => {
      if (!o.isMesh || o.isSkinnedMesh || !o.geometry || !o.geometry.attributes.position || o.geometry.boundsTree) return;
      const g = o.geometry;
      if ((g.index ? g.index.count : g.attributes.position.count) / 3 < 500) return; // small: plain test is fine
      if (g.morphAttributes && Object.keys(g.morphAttributes).length) return;
      try { g.boundsTree = new lib.MeshBVH(g); o.raycast = lib.acceleratedRaycast; n++; } catch (e) { reportProblem('bvh', e); }
    });
    return n;
  }
  // On headsets and phones, textures larger than 2048 px are scaled down when the model loads
  // (an 8K texture needs about 350 MB of graphics memory; at 2K it is about 22 MB).
  const TEX_MAX = DEVICE === 'desktop' ? 0 : 2048;
  function capTextures(root) {
    if (!TEX_MAX) return 0;
    const done = new Set();
    let n = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        if (!m) continue;
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'bumpMap']) {
          const t = m[k], img = t && t.image;
          if (!t || done.has(t) || !img || !(img.width > TEX_MAX || img.height > TEX_MAX)) continue;
          done.add(t);
          const sc = TEX_MAX / Math.max(img.width, img.height);
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.width * sc)); c.height = Math.max(1, Math.round(img.height * sc));
          try { c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); } catch (e) { continue; }
          if (img.close) try { img.close(); } catch (e) { /* ImageBitmap */ }
          t.image = c; t.needsUpdate = true; n++;
        }
      }
    });
    return n;
  }
  // What a model costs to draw, for the Objects list (and a warning when it is heavy for headsets).
  function modelStats(root) {
    let parts = 0, tris = 0, texBytes = 0;
    const seen = new Set();
    root.traverse((o) => {
      if (!o.isMesh || (o.userData && o.userData.cutCap)) return;
      parts++;
      const g = o.geometry;
      if (g) tris += (g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0) / 3;
      for (const m of [].concat(o.material)) {
        if (!m) continue;
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'bumpMap']) {
          const t = m[k];
          if (t && t.image && !seen.has(t)) { seen.add(t); texBytes += (t.image.width || 0) * (t.image.height || 0) * 4 * 1.33; }
        }
      }
    });
    const heavy = tris > 500000 || parts > 300 || texBytes > 200 * 1048576;
    return { parts, tris: Math.round(tris), texMB: Math.round(texBytes / 1048576), heavy };
  }
  const fmtK = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

  function onModelLoaded(rec) {
    const mesh = rec.content.getObject3D('mesh');
    if (!mesh) return;
    mesh.position.set(0, 0, 0);
    rec.root.object3D.updateMatrixWorld(true);
    const animated = (mesh.animations || []).some((c) => c && c.tracks && c.tracks.length);
    rec.merge = animated || params.get('merge') === 'off' ? null : mergeModel(mesh);
    rec.texScaled = capTextures(mesh);
    rec.bvh = indexForRays(mesh);
    rec.root.object3D.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const inv = new THREE.Matrix4().copy(rec.content.object3D.matrixWorld).invert();
    mesh.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      box.union(b);
    });
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    mesh.position.set(-c.x, -box.min.y, -c.z);
    rec.size = box.getSize(new THREE.Vector3());
    rec.content.object3D.updateMatrixWorld(true);
    if (window.VSNLook) VSNLook.shadows(mesh, true, true);
    modelPicking(rec, mesh);
    if (rec.cut) clearCut(rec);
    applyCut(rec);
    setupAnim(rec, mesh);
    buildCull(rec, mesh);
    rec.stats = modelStats(mesh);
    if (onOldSpot(rec)) resetToSlot(rec.data.id); // from an earlier booth layout
    if (rec.merge) console.info(`"${itemTitle(rec.data)}": ${rec.merge.before} objects merged into ${rec.merge.after}`);
    refreshRaycasters();
    refreshSelection();
    if (adjustId === rec.data.id) syncAdjustUI();

    if (justUploaded.has(rec.data.id)) {
      justUploaded.delete(rec.data.id);
      const maxDim = Math.max(rec.size.x, rec.size.y, rec.size.z);
      const fit = exhibitOf(rec.data) ? fitPatchFor(rec) : null;
      if (fit && Math.abs(fit - 1) > 0.02) {
        itemPatch(rec.data.id, { s: fit });
        toast(fit < 1 ? 'Model scaled to fit its booth. Click it and choose Adjust for real size (1:1).' : `"${itemTitle(rec.data)}" is ready.`, 6000);
      } else if (!exhibitOf(rec.data) && (maxDim > 18 || maxDim < 0.3)) {
        send({ type: 'item-update', id: rec.data.id, s: +(6 / maxDim).toPrecision(4) });
        toast(maxDim > 18 ? 'Large model: scaled down to fit the room. Use "1:1" in Objects for real size.' : 'Small model: scaled up to be visible. Use "1:1" in Objects for real size.', 6000);
      } else toast(`"${itemTitle(rec.data)}" is ready.`);
      const st = rec.stats;
      if (st && st.heavy) setTimeout(() => toast(`Heavy model: ${fmtK(st.tris)} triangles, ${st.parts} parts${st.texMB >= 16 ? `, ${st.texMB} MB of textures` : ''}. It may run slowly on headsets. Simplify it before export if you can (coarse detail, fewer families).`, 7000), 6200);
    }
    refreshPanel('objects');
  }

  // ---------------- draw distance ----------------
  // Uploaded models, and the separate parts inside them, are hidden when they are farther from
  // you than the draw distance, so big buildings and full booths stay smooth on headsets and
  // phones. The distance is to the nearest point of each part's box, so a floor you stand on
  // never disappears. Each device remembers its own setting; 0 means no limit.
  const DRAW_STEPS = [10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 0];
  const DRAW_DEFAULT = { headset: 25, phone: 35, desktop: 80 }[DEVICE];
  const DRAW_SLACK = 1.5; // metres past the limit before a part hides, so edges don't flicker
  const fmtDraw = (m) => (m ? `${m} m` : 'No limit');
  let drawDist = (() => {
    const v = parseFloat(params.get('draw') != null ? params.get('draw') : store.get('vsn.draw'));
    return Number.isFinite(v) && v >= 0 ? v : DRAW_DEFAULT;
  })();
  let drawDirty = true;
  const cullFrom = new THREE.Vector3(Infinity, 0, 0);
  const cullPos = new THREE.Vector3();
  function setDrawDistance(m, remember) {
    drawDist = m;
    if (remember !== false) store.set('vsn.draw', String(m));
    drawDirty = true;
    cullModels();
  }
  // One raycast filter per mesh: nothing hidden by distance and nothing on the cut-away side is clickable.
  function modelPicking(rec, mesh) {
    mesh.traverse((o) => {
      if (!o.isMesh || (o.userData && o.userData.cutCap) || o.userData.vsnPick) return;
      const base = o.raycast;
      o.userData.vsnPick = true;
      o.raycast = function (rc, out) {
        if (rec.cull && (rec.cull.hidden || !this.visible)) return;
        const start = out.length;
        base.call(this, rc, out);
        const cut = rec.cut;
        if (cut) for (let k = out.length - 1; k >= start; k--) if (cut.world.distanceToPoint(out[k].point) < -1e-4) out.splice(k, 1);
      };
    });
  }
  function buildCull(rec, mesh) {
    const parts = [];
    mesh.traverse((o) => {
      if (!o.isMesh || !o.geometry || (o.userData && o.userData.cutCap)) return;
      if (!o.visible) return; // hidden in the file itself: leave it alone
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      parts.push({ o, box: new THREE.Box3() });
    });
    rec.content.object3D.visible = true;
    rec.cull = { parts, box: new THREE.Box3(), hidden: false, stale: true, out: 0 };
    drawDirty = true;
    cullModels();
  }
  function cullBoxes(rec) {
    const c = rec.cull;
    rec.root.object3D.updateMatrixWorld(true);
    c.box.makeEmpty();
    for (const p of c.parts) {
      p.box.copy(p.o.geometry.boundingBox).applyMatrix4(p.o.matrixWorld);
      c.box.union(p.box);
    }
    c.stale = false;
  }
  function cullModel(rec, pos) {
    const c = rec.cull;
    if (c.stale) cullBoxes(rec);
    const D = drawDist;
    let changed = false;
    const hideAll = D > 0 && c.box.distanceToPoint(pos) > D + (c.hidden ? 0 : DRAW_SLACK);
    if (hideAll !== c.hidden) {
      c.hidden = hideAll;
      rec.content.object3D.visible = !hideAll;
      changed = true;
    }
    if (hideAll || c.parts.length < 2 || rec.anim) return changed; // moving parts: hide the model as a whole only
    let out = 0;
    for (const p of c.parts) {
      const d = D > 0 ? p.box.distanceToPoint(pos) : 0;
      const show = !(D > 0) || d <= D || (p.o.visible && d <= D + DRAW_SLACK);
      if (show !== p.o.visible) { p.o.visible = show; changed = true; }
      if (!show) out++;
    }
    c.out = out;
    return changed;
  }
  // Runs a few times a second, and only does work after you move or something changes.
  function cullModels() {
    const cam = scene.camera;
    if (!cam) return;
    cam.getWorldPosition(cullPos);
    if (!drawDirty && cullPos.distanceToSquared(cullFrom) < 0.09) return;
    cullFrom.copy(cullPos);
    drawDirty = false;
    let changed = false;
    for (const rec of items.values()) if (rec.cull && rec.content && rec.content.getObject3D('mesh')) changed = cullModel(rec, cullPos) || changed;
    if (changed && window.VSNLook) VSNLook.refreshShadows();
  }
  setInterval(cullModels, 150);

  // ---------------- animated models ----------------
  // Animations in an uploaded glTF play for everyone in step: the first clip starts on its own and
  // loops. Anyone can pause, play, switch looping off (it then plays once and stops on the last
  // frame) or pick another clip. Time comes from the server clock, so every device shows the same frame.
  const ANIM_DEFAULT = { i: 0, p: true, l: true, pos: 0, at: null };
  AFRAME.registerComponent('vsn-model-anim', {
    tick() {
      const rec = this.rec;
      if (!rec || !rec.anim || (rec.cull && rec.cull.hidden)) return;
      animFrame(rec);
    }
  });
  function animState(rec) {
    const a = Object.assign({}, ANIM_DEFAULT, rec.data.anim || {});
    if (!rec.data.anim) a.at = rec.data.ts || 0; // never touched: playing since it was uploaded
    if (!rec.anim.clips[a.i]) a.i = 0;
    return a;
  }
  // Where the clip is now, in seconds, and whether a clip that does not loop has finished.
  function animTime(rec) {
    const a = animState(rec);
    const dur = rec.anim.clips[a.i].duration || 0;
    let t = a.p ? (serverNow() - (a.at || 0)) / 1000 : a.pos;
    if (!(dur > 0)) return { t: 0, dur, ended: false, a };
    if (a.l) return { t: ((t % dur) + dur) % dur, dur, ended: false, a };
    return { t: clamp(t, 0, dur), dur, ended: a.p && t >= dur, a };
  }
  function animFrame(rec) {
    const an = rec.anim;
    const { t, a } = animTime(rec);
    if (an.current !== a.i) {
      if (an.action) an.action.stop();
      an.action = an.mixer.clipAction(an.clips[a.i]);
      an.action.setLoop(THREE.LoopRepeat, Infinity);
      an.action.clampWhenFinished = true;
      an.action.play();
      an.current = a.i;
    }
    an.action.paused = false;
    an.action.time = Math.min(t, Math.max(0, an.clips[a.i].duration - 1e-4));
    an.mixer.update(0);
    const ended = !a.l && a.p && t >= an.clips[a.i].duration;
    if (ended !== !!an.ended) { an.ended = ended; if (an.moving !== undefined) applyAnimShadow(rec); if (menuItemId === rec.data.id) syncMenuAnim(rec); }
  }
  function applyAnimShadow(rec) {
    const st = animTime(rec);
    const moving = st.a.p && !st.ended;
    if (rec.anim.moving === moving) return;
    rec.anim.moving = moving;
    rec.anim.mesh.traverse((o) => { if (o.isMesh && !(o.userData && o.userData.cutCap)) o.castShadow = !moving; });
    if (window.VSNLook) VSNLook.refreshShadows();
  }
  function setupAnim(rec, mesh) {
    rec.anim = null;
    const clips = (mesh.animations || []).filter((c) => c && c.duration > 0 && c.tracks && c.tracks.length);
    if (!clips.length) { rec.content.removeAttribute('vsn-model-anim'); return; }
    rec.anim = { mixer: new THREE.AnimationMixer(mesh), clips, action: null, current: -1, mesh };
    rec.content.setAttribute('vsn-model-anim', '');
    rec.content.components['vsn-model-anim'].rec = rec;
    applyAnim(rec);
  }
  // A moving model can't use the shadow map, which is only redrawn when something changes:
  // it casts no shadow while it plays, and casts one again when paused or finished.
  function applyAnim(rec) {
    if (!rec.anim) return;
    animFrame(rec);
    if (rec.anim.moving === undefined) rec.anim.moving = null;
    applyAnimShadow(rec);
    if (menuItemId === rec.data.id) { if (scene.is('vr-mode')) openVrItemMenu(rec.data.id); else syncMenuAnim(rec); }
  }
  // Change the shared state from the current frame, so nothing jumps.
  function sendAnim(id, change) {
    const rec = items.get(id);
    if (!rec || !rec.anim) return;
    const { t, dur, ended, a } = animTime(rec);
    const next = { i: a.i, p: a.p, l: a.l, pos: t };
    Object.assign(next, change);
    if (change.i !== undefined && change.i !== a.i) next.pos = 0;
    if (change.p === true && ended) next.pos = 0; // Play after the end starts again
    if (change.p === true && !a.l && !next.l && t >= dur) next.pos = 0;
    next.at = next.p ? serverNow() - next.pos * 1000 : null;
    itemPatch(id, { anim: next });
  }
  function animLabel(rec) {
    const { a, ended } = animTime(rec);
    return { play: !a.p || ended ? (ended ? 'Replay' : 'Play') : 'Pause', loop: a.l, name: rec.anim.clips[a.i].name || `Animation ${a.i + 1}`, i: a.i };
  }

  // ---------------- section cuts ----------------
  // A cut is one clipping plane in the model's own space: axis y = horizontal (plan),
  // x or z = vertical. t is the position across the model's bounding box (0-1), and f picks
  // the side that stays. Inside faces exposed by the cut are filled with a solid section colour.
  const CUT_COLOR = 0xd2553a;
  const AXIS_I = { x: 0, y: 1, z: 2 };
  function cutValue(rec, cut) { // position of the cut in model units, measured from the box edge
    const len = rec.size[cut.a];
    return { lo: cut.a === 'y' ? 0 : -len / 2, len, at: cutClamp(rec, cut).t * len };
  }
  // A cut never removes the whole model: some of it always stays, so it can still be pointed at
  // and clicked. A plan cut keeps at least the bottom 0.5 m (the slab and site), and never less
  // than 6% of the model; vertical cuts keep at least 6%.
  function cutKeep(rec, cut) {
    const len = rec && rec.size ? rec.size[cut.a] : 0;
    return cut.a === 'y' && len > 0 ? clamp(0.5 / len, 0.06, 0.3) : 0.06;
  }
  function cutClamp(rec, cut) {
    if (!cut) return cut;
    const k = cutKeep(rec, cut);
    const t = cut.f ? Math.min(cut.t, 1 - k) : Math.max(cut.t, k); // f: the high side stays
    return t === cut.t ? cut : { ...cut, t: +t.toFixed(4) };
  }
  function setupCut(rec, mesh) {
    const world = new THREE.Plane();
    const capMat = new THREE.MeshBasicMaterial({ color: CUT_COLOR, side: THREE.BackSide, clippingPlanes: [world] });
    capMat.toneMapped = false;
    const cut = { local: new THREE.Plane(), world, capMat, caps: [], mats: new Set(), meshes: [] };
    scene.renderer.localClippingEnabled = true;
    const skip = (o) => o.userData && o.userData.cutCap;
    mesh.traverse((o) => {
      if (!o.isMesh || skip(o)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const seeThrough = mats.some((m) => m && (m.transparent || m.opacity < 1));
      mats.forEach((m) => {
        if (!m || cut.mats.has(m)) return;
        m.clippingPlanes = [world]; m.clipShadows = true;
        // an opaque double-sided surface would draw its own back faces over the section fill
        if (!seeThrough && m.side === THREE.DoubleSide) { m.userData.cutSide = m.side; m.side = THREE.FrontSide; }
        m.needsUpdate = true; cut.mats.add(m);
      });
      cut.meshes.push(o); // clicks skip the removed side: see modelPicking()
      if (!o.isSkinnedMesh && !o.morphTargetInfluences && !seeThrough) {
        const cap = new THREE.Mesh(o.geometry, capMat);
        cap.userData.cutCap = true;
        cap.raycast = () => {};
        cap.castShadow = false; cap.receiveShadow = false;
        o.add(cap);
        cut.caps.push(cap);
      }
    });
    rec.cut = cut;
  }
  function clearCut(rec) {
    const cut = rec.cut;
    if (!cut) return;
    cut.caps.forEach((c) => { if (c.parent) c.parent.remove(c); });
    cut.mats.forEach((m) => {
      m.clippingPlanes = null;
      if (m.userData.cutSide !== undefined) { m.side = m.userData.cutSide; delete m.userData.cutSide; }
      m.needsUpdate = true;
    });
    cut.capMat.dispose();
    rec.cut = null;
    updateCutNotes(rec);
    if (window.VSNLook) VSNLook.refreshShadows();
  }
  function updateCutWorld(rec) {
    rec.root.object3D.updateMatrixWorld(true);
    rec.cut.world.copy(rec.cut.local).applyMatrix4(rec.content.object3D.matrixWorld);
  }
  function updateCutNotes(rec) {
    const v = new THREE.Vector3();
    for (const n of notes.values()) {
      if (n.data.on !== rec.data.id) continue;
      n.el.setAttribute('visible', !rec.cut || rec.cut.local.distanceToPoint(v.fromArray(n.data.p)) > -0.02);
    }
  }
  function applyCut(rec) {
    if (rec.data.kind !== 'model') return;
    const cut = rec.data.cut;
    const mesh = rec.content && rec.content.getObject3D('mesh');
    if (!cut) { clearCut(rec); return; }
    if (!mesh || !rec.size) return; // applied again once the model has loaded
    if (!rec.cut) setupCut(rec, mesh);
    const { lo, at } = cutValue(rec, cut);
    const n = new THREE.Vector3();
    n.setComponent(AXIS_I[cut.a], cut.f ? 1 : -1); // f false keeps the low side (below, left, back)
    rec.cut.local.set(n, cut.f ? -(lo + at) : lo + at);
    updateCutWorld(rec);
    updateCutNotes(rec);
    if (window.VSNLook) VSNLook.refreshShadows();
  }

  function buildPdfPanel(rec) {
    const it = rec.data;
    const h = PDF_W * 1.294; // A4/Letter portrait until the real page size is known
    const panel = el('a-plane', { class: 'clickable item-surface pdf-page', width: PDF_W, height: h, position: `0 ${PDF_BASE + h / 2} 0` }, rec.inner);
    panel.setAttribute('material', { shader: 'flat', color: '#ffffff', side: 'double' });
    rec.content = panel;
    if (window.VSNLook) VSNLook.untoned(panel);
    panel.addEventListener('click', (e) => onSurfaceClick(e, it.id));
    const back = el('a-box', { class: 'pdf-back', width: PDF_W + 0.06, height: h + 0.06, depth: 0.03, position: `0 ${PDF_BASE + h / 2} -0.02` }, rec.inner);
    back.setAttribute('material', { color: '#262b33', roughness: 0.45, metalness: 0.1 });
    castShadow(back);
    const stand = rec.stand = el('a-box', { class: 'pdf-stand', width: 0.05, height: PDF_BASE, depth: 0.05, position: `0 ${PDF_BASE / 2} -0.05` }, rec.inner);
    stand.setAttribute('material', { color: '#9aa2ab', roughness: 0.3, metalness: 0.85 });
    castShadow(stand);
    const foot = rec.foot = el('a-cylinder', { radius: 0.28, height: 0.02, position: '0 0.01 -0.05', 'segments-radial': 40 }, rec.inner);
    foot.setAttribute('material', { color: '#262b33', roughness: 0.4, metalness: 0.2 });
    castShadow(foot);
    const title = el('a-entity', { class: 'pdf-title', position: `0 ${PDF_BASE + h + 0.08} 0` }, rec.inner);
    title.setAttribute('text', { value: font3d(itemTitle(it)), align: 'center', color: '#1b1f27', width: 1.6, wrapCount: 36 });
    // Page arrows sit at the sides of the page, half way up, so the object menu (which opens at the
    // bottom of a screen) never covers them. The page number sits under the page.
    // They work with mouse, touch, laser and gaze.
    const ax = PDF_W / 2 + 0.13;
    rec.prevBtn = vrButton(rec.inner, '<', -ax, PDF_BASE + h / 2, 0.16, 0.34, () => turnPage(it.id, -1), { charSize: 0.1 });
    rec.nextBtn = vrButton(rec.inner, '>', ax, PDF_BASE + h / 2, 0.16, 0.34, () => turnPage(it.id, 1), { charSize: 0.1 });
    rec.pageLabel = el('a-entity', { class: 'pdf-page-label', position: `0 ${PDF_BASE - 0.07} 0.02` }, rec.inner);
    rec.pageLabel.setAttribute('text', { value: 'Loading...', align: 'center', color: '#1b1f27', width: 0.9, wrapCount: 14 });
    syncPdfStand(rec);
    loadPdf(rec);
  }

  // ---------------- room shortcuts (portals) ----------------
  function buildPortal(rec) {
    const it = rec.data;
    const frame = (w, h, d, x, y) => {
      const b = el('a-box', { width: w, height: h, depth: d, position: `${x} ${y} 0` }, rec.inner);
      b.setAttribute('material', { color: '#262b33', roughness: 0.45, metalness: 0.1 });
      castShadow(b);
    };
    frame(0.12, 2.36, 0.14, -0.66, 1.18);
    frame(0.12, 2.36, 0.14, 0.66, 1.18);
    frame(1.44, 0.14, 0.14, 0, 2.35);
    const door = el('a-plane', { class: 'clickable item-surface portal-surface', width: 1.2, height: 2.24, position: '0 1.12 0' }, rec.inner);
    door.setAttribute('material', { shader: 'flat', color: '#4d8fe0', opacity: 0.78, transparent: true, side: 'double' });
    door.setAttribute('animation__glow', { property: 'material.opacity', from: 0.62, to: 0.9, dur: 1400, dir: 'alternate', loop: true, easing: 'easeInOutSine' });
    door.addEventListener('mouseenter', () => door.setAttribute('material', 'color', '#86b4ef'));
    door.addEventListener('mouseleave', () => door.setAttribute('material', 'color', '#4d8fe0'));
    door.addEventListener('click', (e) => { e.stopPropagation(); if (!fromDrag(e)) enterPortal(it.id); });
    rec.content = door;
    const sign = el('a-entity', { position: '0 2.62 0' }, rec.inner);
    sign.setAttribute('geometry', { primitive: 'plane', width: 1.6, height: 0.3 });
    sign.setAttribute('material', { color: '#1b1f27', shader: 'flat', side: 'double' });
    rec.portalLabel = el('a-entity', { position: '0 0 0.005' }, sign);
    rec.portalLabel.setAttribute('text', { value: font3d(it.name).slice(0, 40), align: 'center', color: '#ffffff', width: 1.5, wrapCount: 22 });
    const hint = el('a-entity', { position: '0 1.12 0.01' }, rec.inner);
    hint.setAttribute('text', { value: 'Enter room', align: 'center', color: '#ffffff', width: 1.2, wrapCount: 14 });
    rec.size = new THREE.Vector3(1.44, 2.77, 0.14);
  }

  async function enterPortal(id) {
    const rec = items.get(id);
    if (!rec || !joined) return;
    const target = rec.data.target;
    try {
      const r = await fetch(`/api/rooms/${encodeURIComponent(target)}`, { cache: 'no-store' });
      if (!r.ok) return toast('That room no longer exists.', 3500);
      const info = (await r.json()).room;
      toast(`Going to "${info.name}"...`, 1800);
      switchRoom(info.slug, info.name);
    } catch (e) { toast('Could not reach that room. Check your connection.', 3500); }
  }

  // Leave this room and join another without reloading the page, so VR stays on.
  function switchRoom(slug, name) {
    ['#composer', '#detail', '#panel', '#upload'].forEach((s) => { if (!$(s).hidden) closeSheet(s); });
    closeVrKeyboard(); closeVrPanel(); hideGhost();
    const old = ws;
    ws = null;
    if (old) { old.onclose = null; old.onmessage = null; try { old.close(); } catch (e) { /* ignore */ } }
    for (const id of [...peers.keys()]) removePeer(id);
    for (const id of [...notes.keys()]) removeNote(id);
    for (const id of [...items.keys()]) removeItem(id);
    sendSpeaking(false);
    speaking = false;
    me.id = null;
    ROOM = slug;
    roomInfo = { slug, name: name || slug, desc: '', mine: false };
    $('#roomLabel').textContent = roomInfo.name;
    updatePeopleCount();
    const u = new URL(location.href); u.searchParams.set('room', slug); history.replaceState(null, '', u);
    placeAtSpawn();
    reconnectDelay = 1000;
    connect();
  }

  function showShortcut() {
    openPanel('shortcut', 'Add a room shortcut', (body) => {
      el('p', { class: 'fine' }, body).textContent = 'Creates a doorway in front of you. Anyone can walk through it to the other room, even in VR. A doorway back is added in the new room.';
      const form = el('form', { class: 'create' }, body);
      const name = el('input', { maxlength: '40', placeholder: 'New room name, e.g. Level 2 MEP review', required: '' }, form);
      const desc = el('input', { maxlength: '140', placeholder: 'Short description (optional)' }, form);
      const lab = el('label', { class: 'check' }, form);
      const unl = el('input', { type: 'checkbox' }, lab);
      lab.appendChild(document.createTextNode(' Unlisted (only reachable by link or doorway)'));
      const go = el('button', { type: 'submit', class: 'btn primary' }, form);
      go.textContent = 'Create room and doorway';
      const msg = el('p', { class: 'fine' }, body);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        go.disabled = true;
        try {
          const r = await fetch('/api/rooms', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name.value, desc: desc.value, unlisted: unl.checked, key: KEY, returnTo: ROOM, author: me.name })
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || 'Could not create the room.');
          placePortal(data.room.slug);
          closeSheet('#panel');
          toast(`Room "${data.room.name}" created. Its doorway is in front of you.`, 4000);
        } catch (err) { msg.textContent = err.message; go.disabled = false; }
      });

      el('h4', {}, body).textContent = 'Or link a room that already exists';
      const list = el('div', { class: 'room-list' }, body);
      el('p', { class: 'fine' }, list).textContent = 'Loading rooms...';
      fetch('/api/rooms', { cache: 'no-store' }).then((r) => r.json()).then((d) => {
        list.innerHTML = '';
        const rooms = (d.rooms || []).filter((r) => r.slug !== ROOM);
        if (!rooms.length) { el('p', { class: 'fine' }, list).textContent = 'No other rooms yet.'; return; }
        for (const r of rooms) {
          const b = el('button', { type: 'button', class: 'room-row' }, list);
          el('b', {}, b).textContent = r.name;
          el('span', { class: 'meta' }, b).textContent = `Add a doorway to this room · ${roomMeta(r)}`;
          b.onclick = () => { placePortal(r.slug); closeSheet('#panel'); toast(`Doorway to "${r.name}" placed in front of you.`); };
        }
      }).catch(() => { list.innerHTML = ''; el('p', { class: 'fine' }, list).textContent = 'Could not load rooms.'; });
    });
  }

  function placePortal(target) {
    const f = viewerFrame(2.6);
    send({ type: 'portal-add', target, p: f.p, ry: f.ry });
  }

  function layoutPdf(rec, aspect) {
    const h = PDF_W * aspect;
    const y = PDF_BASE + h / 2;
    rec.content.setAttribute('height', h);
    rec.content.setAttribute('position', `0 ${y} 0`);
    const back = rec.inner.querySelector('.pdf-back');
    back.setAttribute('height', h + 0.06);
    back.setAttribute('position', `0 ${y} -0.02`);
    rec.inner.querySelector('.pdf-title').setAttribute('position', `0 ${PDF_BASE + h + 0.08} 0`);
    const ax = PDF_W / 2 + 0.13;
    if (rec.prevBtn) { rec.prevBtn.setAttribute('position', `${-ax} ${y} 0.004`); rec.nextBtn.setAttribute('position', `${ax} ${y} 0.004`); }
    rec.size = new THREE.Vector3(PDF_W, PDF_BASE + h, 0.1);
    if (window.VSNLook) VSNLook.refreshShadows();
  }

  // A PDF hung on a wall (lifted off the floor) has no stand.
  function syncPdfStand(rec) {
    if (!rec.stand) return;
    const onFloor = (rec.data.p && rec.data.p[1] || 0) < 0.05;
    rec.stand.setAttribute('visible', onFloor);
    rec.foot.setAttribute('visible', onFloor);
  }
  // Height / width of the page a PDF is showing (portrait until it has loaded).
  function pdfAspect(rec) {
    const tex = rec && rec.textures && rec.textures.get(rec.data.page || 1);
    return tex && tex.userData.aspect || 1.294;
  }

  // pdf.js draws a page in small steps, each started with window.requestAnimationFrame. Inside an
  // immersive VR session the headset stops calling that (it only runs the session's own frames),
  // so a page started in VR would never finish and stay white. While a page is being drawn, each
  // step also gets a timer and runs on whichever comes first.
  let pdfDrawing = 0;
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCaf = window.cancelAnimationFrame.bind(window);
  const rafBoth = new Map();
  let rafId = 0;
  window.requestAnimationFrame = (cb) => {
    if (!pdfDrawing) return nativeRaf(cb);
    const id = --rafId; // negative ids never clash with the browser's own
    let done = false;
    const run = (t) => { if (done) return; done = true; const r = rafBoth.get(id); rafBoth.delete(id); if (r) { nativeCaf(r.raf); clearTimeout(r.to); } cb(t === undefined ? performance.now() : t); };
    rafBoth.set(id, { raf: nativeRaf(run), to: setTimeout(run, 20) });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    const r = rafBoth.get(id);
    if (!r) return nativeCaf(id);
    rafBoth.delete(id); nativeCaf(r.raf); clearTimeout(r.to);
  };

  let pdfjsPromise = null;
  function loadPdfjs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import('/vendor/pdfjs/legacy/build/pdf.min.mjs').then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
        return lib;
      });
    }
    return pdfjsPromise;
  }

  async function loadPdf(rec) {
    try {
      const lib = await loadPdfjs();
      // Off-screen canvases and the browser's image decoder are switched off: standalone headset
      // browsers have been unreliable with them, and pdf.js works without them.
      const slow = setTimeout(() => { if (!rec.pages && rec.pageLabel) { rec.pageLabel.setAttribute('text', { value: 'Still loading...' }); reportProblem('pdf-slow', { message: `${itemTitle(rec.data)} not open after 25 s` }); } }, 25000);
      rec.doc = await lib.getDocument({ url: rec.data.url, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
        isOffscreenCanvasSupported: false, isImageDecoderSupported: false }).promise;
      clearTimeout(slow);
      rec.pages = rec.doc.numPages;
      await showPdfPage(rec);
      if (onOldSpot(rec)) resetToSlot(rec.data.id); // from an earlier booth layout
      updatePdfNoteVisibility(rec);
      if (justUploaded.has(rec.data.id)) {
        justUploaded.delete(rec.data.id);
        // In a booth: make the document as big as the booth allows, staying below the booth sign.
        const where = exhibitOf(rec.data);
        const tex = rec.textures.get(rec.data.page || 1);
        if (where && where.booth && tex) {
          if (rec.data.slot === 'wall') {
            const sp = slotPlacement(rec.data.booth, 'wall', tex.userData.aspect);
            if (sp && (Math.abs(sp.s - (rec.data.s || 1)) > 0.005 || Math.abs(sp.p[1] - rec.data.p[1]) > 0.005)) itemPatch(rec.data.id, { p: sp.p, s: sp.s });
          } else {
            const s = +Math.min(1, 2.85 / (PDF_BASE + PDF_W * tex.userData.aspect)).toFixed(3);
            if (Math.abs(s - (rec.data.s || 1)) > 0.01) itemPatch(rec.data.id, { s });
          }
        }
        toast(`"${itemTitle(rec.data)}" is ready (${rec.pages} page${rec.pages > 1 ? 's' : ''}).`);
      }
      refreshPanel('objects');
    } catch (e) {
      console.warn('pdf error', e);
      reportProblem('pdf-open', e);
      const gone = e && (e.name === 'MissingPDFException' || /missing/i.test(e.message || ''));
      rec.pageLabel && rec.pageLabel.setAttribute('text', { value: font3d(gone ? 'File missing on the server: replace it' : `Could not open PDF (${(e && e.name) || 'error'})`) });
    }
  }

  async function showPdfPage(rec) {
    if (!rec.doc) return;
    const pg = clamp(rec.data.page || 1, 1, rec.pages);
    const token = ++rec.renderToken;
    rec.pageLabel.setAttribute('text', { value: `${pg} / ${rec.pages}` });
    if (menuItemId === rec.data.id) syncMenuPages(rec);
    let tex = rec.textures.get(pg);
    let aspect;
    if (!tex) {
      const page = await rec.doc.getPage(pg);
      const vp1 = page.getViewport({ scale: 1 });
      const maxPx = DEVICE === 'desktop' ? 2048 : 1600;
      const scale = Math.min(maxPx / vp1.width, maxPx / vp1.height);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      pdfDrawing++;
      try {
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
      } catch (e) {
        pdfDrawing--;
        reportProblem('pdf-page', e);
        if (token === rec.renderToken) rec.pageLabel.setAttribute('text', { value: font3d(`Page ${pg}: could not draw (${(e && e.name) || 'error'})`) });
        return;
      }
      pdfDrawing--;
      tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      tex.userData.aspect = canvas.height / canvas.width;
      rec.textures.set(pg, tex);
      if (rec.textures.size > 6) { // keep memory low on phones and headsets
        const oldest = rec.textures.keys().next().value;
        if (oldest !== pg) { rec.textures.get(oldest).dispose(); rec.textures.delete(oldest); }
      }
    }
    if (token !== rec.renderToken) return;
    aspect = tex.userData.aspect;
    layoutPdf(rec, aspect);
    const mesh = rec.content.getObject3D('mesh');
    if (!mesh) { rec.content.addEventListener('loaded', () => showPdfPage(rec), { once: true }); return; }
    {
      mesh.material.map = tex;
      mesh.material.color.set('#ffffff');
      mesh.material.needsUpdate = true;
    }
  }

  function turnPage(id, delta) {
    const rec = items.get(id);
    if (!rec || !rec.pages) return;
    const pg = clamp((rec.data.page || 1) + delta, 1, rec.pages);
    if (pg === rec.data.page) return;
    updateItem({ id, page: pg }); // show right away, server confirms to everyone
    send({ type: 'item-update', id, page: pg });
  }

  function updatePdfNoteVisibility(rec) {
    for (const n of notes.values()) {
      if (n.data.on === rec.data.id) n.el.setAttribute('visible', !n.data.pg || n.data.pg === rec.data.page);
    }
  }

  // Item manipulation helpers (Objects panel)
  function viewerFrame(dist) {
    const cam = scene.camera;
    const pos = cam.getWorldPosition(new THREE.Vector3());
    const dir = cam.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    const p = pos.clone().addScaledVector(dir, dist);
    // rotate so the item's front (+Z) faces the viewer
    const ry = THREE.MathUtils.radToDeg(Math.atan2(-dir.x, -dir.z));
    return { p: [+p.x.toFixed(3), 0, +p.z.toFixed(3)], ry: +ry.toFixed(1), cam: pos, dir };
  }
  function itemPatch(id, patch) {
    updateItem({ id, ...patch });
    send({ type: 'item-update', id, ...patch });
  }
  function bringHere(id) {
    const rec = items.get(id);
    if (!rec) return;
    const r = rec.size ? Math.max(rec.size.x, rec.size.z) * (rec.data.s || 1) : 2;
    const f = viewerFrame(Math.max(2.2, r / 2 + 1.5));
    itemPatch(id, { p: f.p, ry: f.ry });
  }
  function goTo(id) {
    const rec = items.get(id);
    if (!rec) return;
    const d = rec.data;
    const r = rec.size ? Math.max(rec.size.x, rec.size.z) * (d.s || 1) : 2;
    const ang = THREE.MathUtils.degToRad(d.ry || 0);
    const dist = Math.max(2.2, r / 2 + 1.5);
    const mover = $('#rig').components['rig-move'];
    // turn to face the object, then walk to a spot in front of it
    const f = scene.camera.getWorldDirection(new THREE.Vector3());
    const delta = THREE.MathUtils.radToDeg(Math.atan2(-Math.sin(ang), -Math.cos(ang)) - Math.atan2(f.x, f.z));
    mover.snapTurn(((delta % 360) + 540) % 360 - 180);
    mover.glideTo(d.p[0] + Math.sin(ang) * dist, d.p[2] + Math.cos(ang) * dist);
  }
  function deleteItem(id) {
    const rec = items.get(id);
    if (!rec) return;
    if (confirm(`Delete "${itemTitle(rec.data)}" and its sticky notes for everyone?`)) send({ type: 'item-delete', id });
  }

  // ---------------- uploads ----------------
  let uploadFile = null;
  let uploadXhr = null;
  // Upload into a booth slot (1 model + 3 PDFs per booth), or replace an existing object.
  let uploadMode = null; // { booth } or { replace: id }
  let boothPicked = false; // true once the viewer chose a booth (or came from a booth's sign)
  function boothSummary(n) {
    const c = boothContents(n);
    const pdfs = PDF_SLOTS.filter((sl) => c[sl]).length;
    return `Booth ${n}: ${c.model ? 'model added' : 'no model'}, ${pdfs} of 3 PDFs`;
  }
  function fillBoothSelect(selected) {
    const sel = $('#uploadBooth');
    sel.innerHTML = '';
    for (const b of BOOTHS) {
      const o = el('option', { value: String(b.n) }, sel);
      o.textContent = boothSummary(b.n);
      const c = boothContents(b.n);
      if (c.model && c.wall && c.pdf1 && c.pdf2) o.textContent += ' (full)';
    }
    sel.value = String(selected);
  }
  function uploadKind(f) { return f && f.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'model'; }
  function updateUploadHint() {
    const msg = $('#uploadMsg');
    if (uploadMode && uploadMode.replace) return;
    const n = Number($('#uploadBooth').value);
    if (!uploadFile) { msg.textContent = `Each booth holds 1 model and 3 PDFs (the first PDF goes on the back wall). Max ${config.maxModelMB} MB for models, ${config.maxPdfMB} MB for PDFs.`; return; }
    const kind = uploadKind(uploadFile);
    const slot = freeSlot(n, kind);
    if (!slot) {
      msg.textContent = kind === 'pdf' ? `Booth ${n} already has three PDFs. Pick another booth, or replace one of them from its menu.` : `Booth ${n} already has a model. Pick another booth, or replace it from its menu.`;
      $('#uploadGo').disabled = true;
      return;
    }
    msg.textContent = (slot === 'wall' ? `Goes on the back wall of booth ${n}, larger.` : slot === 'model' ? `Goes into booth ${n} as its model.` : `Goes into booth ${n} on the ${slot === 'pdf1' ? 'left' : 'right'} stand.`) + (uploadFile.size > 30 * 1048576 && kind === 'model' ? ' Large model: it may load slowly on phones and headsets.' : '');
    $('#uploadGo').disabled = false;
  }
  function openUpload(opts) {
    opts = opts || {};
    uploadFile = null;
    $('#uploadForm').reset();
    $('#dropZone').classList.remove('has-file');
    $('#uploadProgress').hidden = true;
    $('#uploadGo').disabled = true;
    const replacing = opts.replace && items.get(opts.replace);
    uploadMode = replacing ? { replace: opts.replace } : { booth: opts.booth };
    boothPicked = !!opts.booth;
    $('#boothField').hidden = !!replacing;
    if (replacing) {
      const d = replacing.data;
      $('#uploadTitle').textContent = `Replace "${itemTitle(d)}"`;
      $('#uploadGo').textContent = 'Replace';
      $('#fileInput').setAttribute('accept', d.kind === 'pdf' ? '.pdf,application/pdf' : '.glb,.gltf,.obj,model/gltf-binary');
      $('#dropLabel').innerHTML = '';
      el('b', {}, $('#dropLabel')).textContent = d.kind === 'pdf' ? 'Choose the new PDF' : 'Choose the new model';
      el('br', {}, $('#dropLabel'));
      el('span', { class: 'fine' }, $('#dropLabel')).textContent = d.kind === 'pdf' ? '.pdf' : '.glb, .gltf or .obj';
      $('#uploadMsg').textContent = 'It keeps its place in the booth and its sticky notes.';
    } else {
      $('#uploadTitle').textContent = 'Add a model or PDF';
      $('#uploadGo').textContent = 'Upload to booth';
      $('#fileInput').setAttribute('accept', '.glb,.gltf,.obj,.pdf,model/gltf-binary,application/pdf');
      $('#dropLabel').innerHTML = '<b>Choose a file</b><br><span class="fine">.glb, .gltf or .obj models, or a .pdf</span>';
      const start = opts.booth || (nearestBooth((b) => freeSlot(b.n, 'model') || freeSlot(b.n, 'pdf')) || BOOTHS[0]).n;
      fillBoothSelect(start);
      updateUploadHint();
    }
    openSheet('#upload');
  }
  $('#uploadBooth').addEventListener('change', () => { boothPicked = true; updateUploadHint(); });
  // If the viewer didn't pick a booth, move to the nearest one with room for this kind of file.
  function autoPickBooth() {
    if (boothPicked || !uploadFile || (uploadMode && uploadMode.replace)) return;
    const kind = uploadKind(uploadFile);
    if (freeSlot(Number($('#uploadBooth').value), kind)) return;
    const b = nearestBooth((bb) => freeSlot(bb.n, kind));
    if (b) $('#uploadBooth').value = String(b.n);
  }
  $('#fileInput').addEventListener('change', () => {
    const f = $('#fileInput').files[0];
    uploadFile = null;
    $('#uploadGo').disabled = true;
    if (!f) return;
    const ext = (f.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    const isPdf = ext === '.pdf';
    if (!['.glb', '.gltf', '.obj', '.pdf'].includes(ext)) {
      $('#uploadMsg').textContent = ext === '.fbx' || ext === '.rvt' || ext === '.ifc'
        ? `${ext.toUpperCase()} files can't be shown directly. Convert to .glb first (see the tips below).`
        : 'Please choose a .glb, .gltf, .obj or .pdf file.';
      return;
    }
    const rep = uploadMode && uploadMode.replace ? items.get(uploadMode.replace) : null;
    if (rep && (rep.data.kind === 'pdf') !== isPdf) { $('#uploadMsg').textContent = rep.data.kind === 'pdf' ? 'Replace a PDF with another PDF.' : 'Replace a model with another model (.glb, .gltf or .obj).'; return; }
    const limit = (isPdf ? config.maxPdfMB : config.maxModelMB) * 1048576;
    if (f.size > limit) { $('#uploadMsg').textContent = `This file is ${fmtMB(f.size)}. The limit is ${fmtMB(limit)}.`; return; }
    uploadFile = f;
    $('#dropZone').classList.add('has-file');
    $('#dropLabel').innerHTML = '';
    const b = el('b', {}, $('#dropLabel')); b.textContent = f.name;
    el('br', {}, $('#dropLabel'));
    el('span', { class: 'fine' }, $('#dropLabel')).textContent = `${isPdf ? 'PDF document' : '3D model'} · ${fmtMB(f.size)} · tap to change`;
    if (rep) { $('#uploadMsg').textContent = 'It keeps its place in the booth and its sticky notes.'; $('#uploadGo').disabled = false; }
    else { autoPickBooth(); updateUploadHint(); }
  });
  $('#uploadForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!uploadFile || uploadXhr) return;
    const kind = uploadKind(uploadFile);
    const q = new URLSearchParams({ name: uploadFile.name });
    if (uploadMode && uploadMode.replace) {
      q.set('replace', uploadMode.replace);
    } else {
      const n = Number($('#uploadBooth').value);
      const slot = freeSlot(n, kind);
      if (!slot) return updateUploadHint();
      const sp = slotPlacement(n, slot);
      q.set('booth', String(n)); q.set('slot', slot);
      q.set('p', sp.p.join(',')); q.set('ry', String(sp.ry));
      if (sp.s) q.set('s', String(sp.s));
    }
    const xhr = new XMLHttpRequest();
    uploadXhr = xhr;
    xhr.open('POST', `/api/rooms/${encodeURIComponent(ROOM)}/upload?${q}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Client-Key', KEY);
    xhr.setRequestHeader('X-Client-Name', encodeURIComponent(me.name));
    if (ADMIN) xhr.setRequestHeader('X-Admin-Key', ADMIN);
    $('#uploadProgress').hidden = false;
    $('#uploadGo').disabled = true;
    const bar = $('#uploadProgress div');
    bar.style.width = '0%';
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) { bar.style.width = `${Math.round(ev.loaded / ev.total * 100)}%`; $('#uploadMsg').textContent = `Uploading... ${Math.round(ev.loaded / ev.total * 100)}%`; } };
    xhr.onload = () => {
      uploadXhr = null;
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (err) { /* ignore */ }
      if ((xhr.status === 201 || xhr.status === 200) && data.item) {
        justUploaded.add(data.item.id);
        if (xhr.status === 200) replaceItem(data.item); else addItem(data.item);
        closeSheet('#upload');
        const where = exhibitOf(data.item);
        toast(xhr.status === 200 ? `Replaced. Loading "${data.item.name}"...` : where ? `Uploaded. "${data.item.name}" is going into booth ${where.booth.n}...` : `Uploaded. Loading "${data.item.name}"...`);
      } else {
        const why = data.error || `Upload failed (${xhr.status}).`;
        $('#uploadMsg').textContent = why;
        $('#uploadProgress').hidden = true;
        $('#uploadGo').disabled = false;
        toast(why, 7000);
        reportProblem('upload', { name: `HTTP ${xhr.status}`, message: why });
      }
    };
    xhr.onerror = () => {
      uploadXhr = null;
      const why = 'Upload failed: the connection dropped. Try again; if it keeps failing, the server may be out of space (see Objects for room storage).';
      $('#uploadMsg').textContent = why; $('#uploadProgress').hidden = true; $('#uploadGo').disabled = false;
      toast(why, 7000);
      reportProblem('upload', { name: 'NetworkError', message: `${uploadFile && uploadFile.size ? Math.round(uploadFile.size / 1048576) + ' MB' : ''} upload dropped` });
    };
    xhr.send(uploadFile);
  });

  // ---------------- sticky notes ----------------
  const NOTE_W = 0.3;
  const WRAP = 20;
  const LINE_H = 0.0285;
  const MAX_LINES = 9;

  function noteLayout(text) {
    let lines = wrapLines(font3d(text), WRAP);
    if (lines.length > MAX_LINES) { lines = lines.slice(0, MAX_LINES); lines[MAX_LINES - 1] = lines[MAX_LINES - 1].slice(0, WRAP - 3) + '...'; }
    const h = Math.max(NOTE_W, 0.075 + lines.length * LINE_H + 0.04);
    return { value: lines.join('\n'), h };
  }

  function addNote(n) {
    if (notes.has(n.id)) { updateNote(n); return; }
    const item = n.on ? items.get(n.on) : null;
    if (n.on && !item) return; // its object was removed
    const root = el('a-entity', { class: 'note' }, item ? item.inner : $('#notes'));
    root.object3D.position.fromArray(n.p);
    root.object3D.quaternion.fromArray(n.q);
    if (item) root.object3D.scale.setScalar(1 / (item.data.s || 1));
    const tilt = el('a-entity', { rotation: `0 0 ${((parseInt(n.id.slice(0, 2), 16) / 255) - 0.5) * 6}` }, root);
    const paper = el('a-box', { class: 'clickable note-paper', depth: 0.006, width: NOTE_W }, tilt);
    paper.setAttribute('material', { roughness: 1, color: n.color });
    const body = el('a-entity', { class: 'note-text' }, tilt);
    body.setAttribute('text', { value: '', color: '#1d1d1f', width: NOTE_W - 0.04, wrapCount: WRAP + 2, align: 'left', anchor: 'center', baseline: 'top' });
    const meta = el('a-entity', { class: 'note-meta' }, tilt);
    meta.setAttribute('text', { value: '', color: '#4b4b4b', width: NOTE_W - 0.04, wrapCount: 34, align: 'left', anchor: 'center', baseline: 'bottom' });
    const pin = el('a-sphere', { class: 'note-pin', radius: 0.011 }, tilt);
    pin.setAttribute('material', { color: '#c0392b', roughness: 0.4 });
    paper.addEventListener('click', (e) => { e.stopPropagation(); if (!fromDrag(e)) openNote(n.id); });
    notes.set(n.id, { data: n, el: root });
    renderNote(n.id);
    if (item && item.data.kind === 'pdf') root.setAttribute('visible', !n.pg || n.pg === item.data.page);
    if (item && item.cut) root.setAttribute('visible', item.cut.local.distanceToPoint(new THREE.Vector3().fromArray(n.p)) > -0.02);
    root.setAttribute('animation__in', { property: 'scale', from: '0.2 0.2 0.2', to: root.object3D.scale.toArray().join(' '), dur: 260, easing: 'easeOutBack' });
    refreshPanel('people');
  }

  function renderNote(id) {
    const rec = notes.get(id);
    const n = rec.data;
    const { value, h } = noteLayout(n.text);
    const paper = rec.el.querySelector('.note-paper');
    paper.setAttribute('height', h);
    paper.setAttribute('material', 'color', n.color);
    const pad = 0.02;
    rec.el.querySelector('.note-text').setAttribute('text', { value });
    rec.el.querySelector('.note-text').setAttribute('position', `0 ${h / 2 - pad - 0.012} 0.0045`);
    rec.el.querySelector('.note-meta').setAttribute('text', { value: font3d(`${n.author}${n.votes ? `   +${n.votes}` : ''}`) });
    rec.el.querySelector('.note-meta').setAttribute('position', `0 ${-h / 2 + pad * 0.8} 0.0045`);
    rec.el.querySelector('.note-pin').setAttribute('position', `0 ${h / 2 - 0.016} 0.006`);
  }

  function updateNote(n) {
    const rec = notes.get(n.id);
    if (!rec) return addNote(n);
    rec.data = n;
    renderNote(n.id);
    if (openNoteId === n.id) { if (!$('#detail').hidden) fillDetail(n); if (vrPanel) openNote(n.id); }
  }

  function removeNote(id) {
    const rec = notes.get(id);
    if (!rec) return;
    if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
    notes.delete(id);
    if (openNoteId === id) { closeSheet('#detail'); closeVrPanel(); openNoteId = null; }
  }

  // Ray hit -> note position & orientation flush with the surface (world space).
  const _n = new THREE.Vector3();
  const _m = new THREE.Matrix4();
  const ORIGIN = new THREE.Vector3();
  function placementFromHit(hit) {
    if (!hit || !hit.point) return null;
    const cam = scene.camera;
    if (hit.face) _n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
    else if (cam) _n.copy(cam.getWorldPosition(new THREE.Vector3()).sub(hit.point)).normalize(); // a line or point: face the viewer
    else _n.set(0, 0, 1);
    if (cam) {
      const toCam = cam.getWorldPosition(new THREE.Vector3()).sub(hit.point);
      if (toCam.dot(_n) < 0) _n.negate();
    }
    const up = Math.abs(_n.y) > 0.98 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    _m.lookAt(_n, ORIGIN, up);
    const q = new THREE.Quaternion().setFromRotationMatrix(_m);
    const p = hit.point.clone().addScaledVector(_n, 0.012);
    return { p, q };
  }
  const arr = (v, d) => v.toArray().map((x) => +x.toFixed(d));

  // Convert a world placement into the local frame of an object, so notes move with it.
  function toItemLocal(itemId, place) {
    const rec = items.get(itemId);
    const inner = rec.inner.object3D;
    inner.updateMatrixWorld(true);
    const lp = inner.worldToLocal(place.p.clone());
    const wq = inner.getWorldQuaternion(new THREE.Quaternion());
    const lq = wq.invert().multiply(place.q);
    return { p: arr(lp, 4), q: arr(lq, 4) };
  }

  let ghost = null;
  function showGhost(place, color) {
    hideGhost();
    ghost = el('a-box', { width: NOTE_W, height: NOTE_W, depth: 0.004 }, $('#notes'));
    ghost.setAttribute('material', { color, opacity: 0.55, transparent: true });
    ghost.object3D.position.copy(place.p);
    ghost.object3D.quaternion.copy(place.q);
  }
  function hideGhost() { if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost); ghost = null; }

  function onSurfaceClick(e, itemId) {
    if (e.stopPropagation) e.stopPropagation();
    if (fromDrag(e) || !joined) return;
    const hit = e.detail && e.detail.intersection;
    const place = placementFromHit(hit);
    if (!place) return;
    if (itemId && items.has(itemId)) return openItemMenu(itemId, place);
    startNoteAt(place, itemId);
  }

  // ---------------- object menu & adjust ----------------
  let menuItemId = null;
  let menuPlace = null;
  let adjustId = null;
  let sectionId = null;
  let vrCutSlider = null; // the cut position bar of the open VR section panel
  let selection = null; // outline around the object being worked on
  // Anyone can replace or remove uploaded models and PDFs; room shortcuts stay with whoever made them.
  const canManage = (d) => !!(d && (d.kind === 'model' || d.kind === 'pdf' || d.mine || me.isAdmin || roomInfo.mine));

  function selectItem(id) {
    if (selection) { scene.object3D.remove(selection.helper); selection = null; }
    const rec = id && (items.get(id) || props.get(id));
    if (!rec) return;
    const helper = new THREE.BoxHelper(rec.inner.object3D, 0x2f6fc4);
    helper.material.depthTest = false; helper.material.transparent = true; helper.material.opacity = 0.9; helper.material.toneMapped = false;
    helper.renderOrder = 5;
    scene.object3D.add(helper);
    selection = { id, helper };
  }
  function refreshSelection() { if (selection) { const rec = items.get(selection.id) || props.get(selection.id); if (rec) selection.helper.setFromObject(rec.inner.object3D); else selectItem(null); } }

  function describeItem(d) {
    const kind = d.kind === 'pdf' ? 'PDF' : '3D model';
    const where = d.booth ? `Booth ${d.booth}` : 'In the hall';
    return `${kind} · ${where} · added by ${d.author}`;
  }

  const NOT_YOURS = 'Only the person who uploaded it, the room creator, or the admin can replace or remove it. Uploaded it from another device or browser? On that one, press the people button and open "Your other devices" to link this one.';
  function openItemMenu(id, place) {
    const rec = items.get(id);
    if (!rec) return;
    ['#adjust', '#section', '#detail', '#composer'].forEach((sel) => { if (!$(sel).hidden) closeSheet(sel); });
    menuItemId = id; menuPlace = place;
    selectItem(id);
    showGhost(place, lastNoteColor);
    if (scene.is('vr-mode')) return openVrItemMenu(id);
    const d = rec.data;
    $('#menuTitle').textContent = itemTitle(d);
    $('#menuMeta').textContent = describeItem(d);
    const manage = canManage(d);
    $('#menuReplaceLbl').textContent = d.kind === 'pdf' ? 'Replace with a new PDF' : 'Replace with a new model';
    $('#menuRemoveLbl').textContent = d.kind === 'pdf' ? 'Remove PDF' : 'Remove model';
    $('#menuSection').hidden = d.kind !== 'model';
    $('#menuPages').hidden = d.kind !== 'pdf';
    syncMenuAnim(rec);
    if (d.kind === 'pdf') syncMenuPages(rec);
    $('#menuSectionSub').textContent = d.cut ? `On: ${cutLabel(d.cut)}` : 'Slice it horizontally or vertically';
    $('#menuReplace').disabled = !manage;
    $('#menuRemove').disabled = !manage;
    $('#menuHint').textContent = manage ? '' : NOT_YOURS;
    openSheet('#itemMenu');
  }
  // Page turning inside the object menu, so it is always at hand while the menu is open.
  function syncMenuPages(rec) {
    if (scene.is('vr-mode')) { if (vrPageText) setVrText(vrPageText, rec.pages ? `Page ${rec.data.page || 1} of ${rec.pages}` : 'Loading...'); return; }
    $('#menuPageLbl').textContent = rec.pages ? `${rec.data.page || 1} / ${rec.pages}` : '...';
    $('#menuPrev').disabled = !rec.pages || (rec.data.page || 1) <= 1;
    $('#menuNext').disabled = !rec.pages || (rec.data.page || 1) >= rec.pages;
  }
  // Animation controls in the object menu (models that have animations)
  function syncMenuAnim(rec) {
    const box = $('#menuAnim');
    if (!rec || !rec.anim) { box.hidden = true; return; }
    if (scene.is('vr-mode')) return;
    box.hidden = false;
    const L = animLabel(rec);
    $('#animPlayLbl').textContent = L.play;
    $('#animPlay').dataset.act = L.play;
    $('#animPlay').setAttribute('aria-pressed', String(L.play === 'Pause'));
    $('#animPlayIco').innerHTML = L.play === 'Pause' ? '&#10074;&#10074;' : '&#9654;';
    $('#animLoop').checked = L.loop;
    const sel = $('#animClip');
    sel.hidden = rec.anim.clips.length < 2;
    if (sel.dataset.for !== rec.data.id || sel.options.length !== rec.anim.clips.length) {
      sel.innerHTML = '';
      rec.anim.clips.forEach((c, i) => { const o = el('option', { value: String(i) }, sel); o.textContent = c.name || `Animation ${i + 1}`; });
      sel.dataset.for = rec.data.id;
    }
    sel.value = String(L.i);
  }
  $('#animPlay').addEventListener('click', () => {
    const rec = items.get(menuItemId);
    if (!rec || !rec.anim) return;
    sendAnim(menuItemId, { p: $('#animPlay').dataset.act !== 'Pause' }); // do what the button says
  });
  $('#animLoop').addEventListener('change', () => sendAnim(menuItemId, { l: $('#animLoop').checked }));
  $('#animClip').addEventListener('change', () => sendAnim(menuItemId, { i: Number($('#animClip').value), p: true }));
  $('#menuPrev').addEventListener('click', () => turnPage(menuItemId, -1));
  $('#menuNext').addEventListener('click', () => turnPage(menuItemId, 1));
  function closeItemMenu(keepGhost) {
    if (!$('#itemMenu').hidden) { $('#itemMenu').hidden = true; syncSheetState(); }
    closeVrPanel();
    if (!keepGhost) hideGhost();
    if (!adjustId) selectItem(null);
    menuItemId = null;
  }
  $('#menuNote').addEventListener('click', () => {
    const id = menuItemId, place = menuPlace;
    closeItemMenu(true);
    if (id && place) startNoteAt(place, id);
  });
  $('#menuAdjust').addEventListener('click', () => { const id = menuItemId; closeItemMenu(); openAdjust(id); });
  $('#menuSection').addEventListener('click', () => { const id = menuItemId; closeItemMenu(); openSection(id); });
  $('#menuReplace').addEventListener('click', () => { const id = menuItemId; closeItemMenu(); openUpload({ replace: id }); });
  $('#menuRemove').addEventListener('click', () => { const id = menuItemId; closeItemMenu(); deleteItem(id); });

  // Adjust: everything goes through itemPatch (applied here at once, sent to everyone throttled)
  let adjustTimer = null; let adjustPending = null;
  function adjustPatch(id, patch, immediate) {
    updateItem({ id, ...patch });
    refreshSelection();
    adjustPending = Object.assign(adjustPending || { id }, patch);
    if (immediate) { clearTimeout(adjustTimer); adjustTimer = null; flushAdjust(); return; }
    if (!adjustTimer) adjustTimer = setTimeout(() => { adjustTimer = null; flushAdjust(); }, 90);
  }
  function flushAdjust() { if (adjustPending) { send({ type: 'item-update', ...adjustPending }); adjustPending = null; } }

  const SCALE_RANGE = { model: [-2.7, 0.7], pdf: [-0.5, 0.5] }; // log10 of the scale
  function scaleText(rec) {
    const d = rec.data, s = d.s || 1;
    if (d.kind === 'pdf') return `${Math.round(s * 100)}%`;
    const ratio = Math.abs(s - 1) < 1e-3 ? 'Real size' : s < 1 ? `1:${+(1 / s).toPrecision(3)}` : `${+s.toPrecision(3)}x`;
    return rec.size ? `${ratio} · ${(rec.size.x * s).toFixed(1)} x ${(rec.size.z * s).toFixed(1)} x ${(rec.size.y * s).toFixed(1)} m` : ratio;
  }
  function syncAdjustUI() {
    if (vrAdjust && vrAdjust.id === adjustId) syncVrAdjust();
    const rec = adjustId && items.get(adjustId);
    if (!rec || $('#adjust').hidden) return;
    const d = rec.data;
    const r = SCALE_RANGE[d.kind] || SCALE_RANGE.model;
    const sl = $('#adjScale');
    sl.min = r[0]; sl.max = r[1];
    if (document.activeElement !== sl) sl.value = Math.log10(d.s || 1);
    $('#adjScaleVal').textContent = scaleText(rec);
    if (document.activeElement !== $('#adjRot')) $('#adjRot').value = Math.round(d.ry || 0) % 360;
    $('#adjRotVal').textContent = `${Math.round(d.ry || 0) % 360}°`;
    $('#adjScaleChips').hidden = d.kind !== 'model';
    $('#adjReset').hidden = !d.booth;
  }
  // On phones the panel covers the lower half of the screen: turn the view so the object
  // sits in the upper half, where it stays visible while you adjust it.
  function frameAboveSheet(id) {
    const rec = items.get(id);
    if (!rec || window.innerWidth >= 640 || scene.is('vr-mode')) return;
    const box = new THREE.Box3().setFromObject(rec.inner.object3D);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const cam = scene.camera.getWorldPosition(new THREE.Vector3());
    const d = c.sub(cam);
    const lc = $('#cam').components['look-controls'];
    if (!lc) return;
    const fov = THREE.MathUtils.degToRad(scene.camera.fov || 80);
    lc.yawObject.rotation.y = Math.atan2(-d.x, -d.z) - $('#rig').object3D.rotation.y;
    lc.pitchObject.rotation.x = Math.atan2(d.y, Math.hypot(d.x, d.z)) - fov * 0.24;
  }
  function openAdjust(id) {
    const rec = items.get(id);
    if (!rec) return;
    adjustId = id;
    selectItem(id);
    if (scene.is('vr-mode')) return openVrAdjust(id);
    $('#adjustTitle').textContent = `Adjust "${itemTitle(rec.data)}"`;
    openSheet('#adjust');
    syncAdjustUI();
    frameAboveSheet(id);
  }
  function closeAdjust() {
    stopVrDrag();
    vrAdjust = null;
    flushAdjust();
    adjustId = null;
    selectItem(null);
    closeVrPanel();
  }
  function moveRelative(id, dir, step) {
    const rec = items.get(id);
    if (!rec) return;
    const f = scene.camera.getWorldDirection(new THREE.Vector3()); f.y = 0;
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
    f.normalize();
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const p = rec.data.p.slice();
    if (dir === 'f') { p[0] += f.x * step; p[2] += f.z * step; }
    if (dir === 'b') { p[0] -= f.x * step; p[2] -= f.z * step; }
    if (dir === 'r') { p[0] += r.x * step; p[2] += r.z * step; }
    if (dir === 'l') { p[0] -= r.x * step; p[2] -= r.z * step; }
    if (dir === 'u') p[1] += step;
    if (dir === 'd') p[1] = Math.max(0, p[1] - step);
    adjustPatch(id, { p: p.map((v) => +v.toFixed(3)) });
  }
  function adjustAction(act) {
    const id = adjustId;
    const rec = id && items.get(id);
    if (!rec) return;
    const d = rec.data;
    const r = SCALE_RANGE[d.kind] || SCALE_RANGE.model;
    const clampS = (v) => +Math.min(10 ** r[1], Math.max(10 ** r[0], v)).toPrecision(5);
    if (act === 's-') adjustPatch(id, { s: clampS((d.s || 1) / 1.1) });
    else if (act === 's+') adjustPatch(id, { s: clampS((d.s || 1) * 1.1) });
    else if (act === 's1') adjustPatch(id, { s: 1 }, true);
    else if (act === 'sfit') { const fit = fitPatchFor(rec); adjustPatch(id, { s: fit || d.s || 1 }, true); }
    else if (act === 'r-') adjustPatch(id, { ry: ((Math.round(d.ry || 0) + 15) % 360 + 360) % 360 });
    else if (act === 'r+') adjustPatch(id, { ry: ((Math.round(d.ry || 0) - 15) % 360 + 360) % 360 });
    else if (act.startsWith('m-')) moveRelative(id, act.slice(2), 0.1);
    else if (act === 'reset') { resetToSlot(id); refreshSelection(); }
    else if (act === 'here') { bringHere(id); refreshSelection(); }
    syncAdjustUI();
  }
  // buttons: tap for one step, hold to keep going
  $('#adjust').querySelectorAll('[data-act]').forEach((b) => {
    const act = b.dataset.act;
    const repeatable = /^(s-|s\+|r-|r\+|m-)/.test(act);
    let t1 = null, t2 = null;
    const stop = () => { clearTimeout(t1); clearInterval(t2); t1 = t2 = null; b.classList.remove('held'); flushAdjust(); };
    if (!repeatable) { b.addEventListener('click', () => adjustAction(act)); return; }
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      b.classList.add('held');
      adjustAction(act);
      t1 = setTimeout(() => { t2 = setInterval(() => adjustAction(act), 70); }, 380);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => b.addEventListener(t, stop));
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); adjustAction(act); } });
  });
  $('#adjScale').addEventListener('input', (e) => { if (adjustId) { adjustPatch(adjustId, { s: +(10 ** Number(e.target.value)).toPrecision(5) }); syncAdjustUI(); } });
  $('#adjScale').addEventListener('change', flushAdjust);
  $('#adjRot').addEventListener('input', (e) => { if (adjustId) { adjustPatch(adjustId, { ry: Number(e.target.value) }); syncAdjustUI(); } });
  $('#adjRot').addEventListener('change', flushAdjust);

  // Section cut panel: shared with everyone, like moving an object
  const CUT_NAMES = { y: 'Horizontal', x: 'Vertical, side to side', z: 'Vertical, front to back' };
  function cutLabel(c) { return c ? `${CUT_NAMES[c.a]} at ${Math.round(c.t * 100)}%` : 'Off'; }
  function cutText(rec) {
    const c = rec.data.cut;
    if (!c) return 'Off';
    if (!rec.size) return `${Math.round(c.t * 100)}%`;
    const len = rec.size[c.a], at = c.t * len; // model units (metres in a Revit export), whatever the display scale
    return c.a === 'y' ? `${at.toFixed(2)} m above the base, of ${len.toFixed(1)} m` : `${at.toFixed(2)} m in from the edge, of ${len.toFixed(1)} m`;
  }
  function sendCut(id, cut, immediate) {
    if (cut) cut = cutClamp(items.get(id), cut);
    adjustPatch(id, { cut }, immediate);
    syncSectionUI();
  }
  function startCut(rec, a) {
    if (!rec.size) return toast('The model is still loading.');
    let t = 0.5, f = false;
    if (a === 'y') { const h = rec.size.y; if (h > 2.6) t = Math.min(0.9, 1.2 / h); } // plan cut 1.2 m above the base for buildings
    else { // remove the half nearer to you, so you look into the cut
      const local = rec.content.object3D.worldToLocal(scene.camera.getWorldPosition(new THREE.Vector3()));
      f = local.getComponent(AXIS_I[a]) < 0;
    }
    return { a, t, f };
  }
  function sectionAction(act) {
    const id = sectionId, rec = id && items.get(id);
    if (!rec) return;
    const c = rec.data.cut;
    if (act === 'off') sendCut(id, null, true);
    else if (act.startsWith('a-')) { const a = act.slice(2); if (!c || c.a !== a) { const n = startCut(rec, a); if (n) sendCut(id, n, true); } }
    else if (!c) return;
    else if (act === 'flip') sendCut(id, { ...c, f: !c.f }, true);
    else if (act === 'c-' || act === 'c+') {
      const step = rec.size ? Math.min(0.02, 0.05 / rec.size[c.a]) : 0.01; // 5 cm, or 2% on small models
      sendCut(id, { ...c, t: +Math.min(1, Math.max(0, c.t + (act === 'c+' ? step : -step))).toFixed(4) });
    }
  }
  function syncSectionUI() {
    const rec = sectionId && items.get(sectionId);
    if (!rec) return;
    if (scene.is('vr-mode')) {
      if (vrSectionText) setVrText(vrSectionText, (`${cutLabel(rec.data.cut)}\n${cutText(rec)}`));
      const sl = vrCutSlider, c = rec.data.cut;
      if (sl) { sl.track.parentNode.setAttribute('visible', !!c); if (c && !sl.dragging) sl.set(c.t); }
      return;
    }
    if ($('#section').hidden) return;
    const c = rec.data.cut;
    $('#section').querySelectorAll('[data-cut]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cut === 'off' ? !c : !!c && 'a-' + c.a === b.dataset.cut)));
    $('#cutCtl').hidden = !c;
    $('#cutVal').textContent = cutText(rec);
    if (c) { const k = cutKeep(rec, c); $('#cutPos').min = c.f ? 0 : k; $('#cutPos').max = c.f ? 1 - k : 1; }
    if (c && document.activeElement !== $('#cutPos')) $('#cutPos').value = c.t;
  }
  function openSection(id) {
    const rec = items.get(id);
    if (!rec || rec.data.kind !== 'model') return;
    sectionId = id;
    selectItem(id);
    if (scene.is('vr-mode')) return openVrSection(id);
    $('#sectionTitle').textContent = `Section cut on "${itemTitle(rec.data)}"`;
    openSheet('#section');
    syncSectionUI();
    frameAboveSheet(id);
  }
  function closeSection() {
    flushAdjust();
    sectionId = null;
    vrSectionText = null; vrCutSlider = null;
    if (!adjustId) selectItem(null);
    closeVrPanel();
  }
  $('#section').querySelectorAll('[data-cut]').forEach((b) => b.addEventListener('click', () => sectionAction(b.dataset.cut)));
  $('#section').querySelectorAll('[data-cutstep]').forEach((b) => {
    const act = b.dataset.cutstep;
    let t1 = null, t2 = null;
    const stop = () => { clearTimeout(t1); clearInterval(t2); t1 = t2 = null; b.classList.remove('held'); flushAdjust(); };
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.classList.add('held'); sectionAction(act); t1 = setTimeout(() => { t2 = setInterval(() => sectionAction(act), 70); }, 380); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => b.addEventListener(t, stop));
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sectionAction(act); } });
  });
  $('#cutPos').addEventListener('input', (e) => {
    const rec = sectionId && items.get(sectionId);
    if (rec && rec.data.cut) sendCut(sectionId, { ...rec.data.cut, t: +Number(e.target.value).toFixed(4) });
  });
  $('#cutPos').addEventListener('change', flushAdjust);

  function startNoteAt(place, itemId) {
    const opts = { mode: 'new', world: place };
    if (itemId && items.has(itemId)) {
      const local = toItemLocal(itemId, place);
      opts.note = { on: itemId, p: local.p, q: local.q };
      const rec = items.get(itemId);
      if (rec.data.kind === 'pdf') opts.note.pg = rec.data.page || 1;
    } else {
      opts.note = { p: arr(place.p, 3), q: arr(place.q, 4) };
    }
    compose(opts);
  }

  function compose(opts) {
    if (opts.world) showGhost(opts.world, lastNoteColor);
    if (scene.is('vr-mode')) openVrKeyboard(opts);
    else openComposer(opts);
  }

  function submitNote(opts, text, color) {
    text = text.trim();
    hideGhost();
    if (!text) return;
    lastNoteColor = color; store.set('vsn.noteColor', color);
    if (opts.mode === 'edit') send({ type: 'note-update', id: opts.id, text, color });
    else send({ type: 'note-add', note: { ...opts.note, text, color } });
  }

  // ---------------- HTML sheets ----------------
  function openComposer(opts) {
    const current = opts.mode === 'edit' ? notes.get(opts.id).data : null;
    let color = current ? current.color : lastNoteColor;
    $('#composerTitle').textContent = current ? 'Edit sticky note' : (opts.note && opts.note.pg ? `New sticky note on page ${opts.note.pg}` : 'New sticky note');
    const ta = $('#noteText');
    ta.value = current ? current.text : '';
    ta.maxLength = config.maxText;
    const count = () => { $('#charCount').textContent = `${ta.value.length}/${config.maxText}`; ta.style.background = color + '55'; };
    ta.oninput = count;
    swatches($('#noteColors'), config.noteColors, color, (c) => { color = c; count(); if (ghost) ghost.setAttribute('material', 'color', c); }, true);
    $('#composerForm').onsubmit = (e) => { e.preventDefault(); closeSheet('#composer', true); submitNote(opts, ta.value, color); };
    count();
    openSheet('#composer');
    setTimeout(() => ta.focus(), 60);
  }

  let openNoteId = null;
  function openNote(id) {
    const rec = notes.get(id);
    if (!rec) return;
    openNoteId = id;
    if (scene.is('vr-mode')) return openVrPanel(rec.data);
    fillDetail(rec.data);
    openSheet('#detail');
  }
  function noteWhere(n) {
    if (!n.on) return '';
    const it = items.get(n.on);
    if (!it) return '';
    return ` · on ${itemTitle(it.data)}${n.pg ? `, page ${n.pg}` : ''}`;
  }
  function fillDetail(n) {
    const paper = $('#detailPaper');
    paper.textContent = n.text;
    paper.style.background = n.color;
    $('#detailMeta').textContent = `${n.author} · ${ago(n.ts)}${n.updated ? ' · edited' : ''}${noteWhere(n)}`;
    $('#voteBtn').textContent = `${n.voted ? 'Voted' : '+1'}${n.votes ? ` (${n.votes})` : ''}`;
    $('#voteBtn').classList.toggle('primary', !!n.voted);
    $('#editBtn').hidden = !n.mine;
    $('#deleteBtn').hidden = !(n.mine || me.isAdmin);
    $('#voteBtn').onclick = () => send({ type: 'note-vote', id: n.id });
    $('#editBtn').onclick = () => { closeSheet('#detail'); compose({ mode: 'edit', id: n.id }); };
    $('#deleteBtn').onclick = () => { if (confirm('Delete this sticky note for everyone?')) { send({ type: 'note-delete', id: n.id }); closeSheet('#detail'); } };
  }

  function syncSheetState() { document.body.classList.toggle('sheet-open', !!document.querySelector('.sheet-wrap:not([hidden])')); }
  function openSheet(sel) { $(sel).hidden = false; syncSheetState(); }
  function closeSheet(sel, keepGhost) {
    $(sel).hidden = true;
    if (sel === '#composer' && !keepGhost) hideGhost();
    if (sel === '#detail') openNoteId = null;
    if (sel === '#panel') $('#panel').dataset.kind = '';
    if (sel === '#upload' && uploadXhr) { uploadXhr.abort(); uploadXhr = null; }
    if (sel === '#itemMenu') closeItemMenu(keepGhost);
    if (sel === '#section') closeSection();
    if (sel === '#adjust') closeAdjust();
    if (sel === '#boothForm') boothFormN = null;
    syncSheetState();
  }
  document.querySelectorAll('.sheet-wrap').forEach((w) => {
    w.addEventListener('click', (e) => { if (e.target === w || e.target.closest('[data-close]')) closeSheet('#' + w.id); });
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') ['#composer', '#detail', '#panel', '#upload', '#itemMenu', '#adjust', '#section', '#boothForm', '#avatarSheet'].forEach((s) => { if (!$(s).hidden) closeSheet(s); });
  });

  const panelBuilders = {};
  function openPanel(kind, title, build) {
    const panel = $('#panel');
    panel.dataset.kind = kind;
    panelBuilders[kind] = { title, build };
    $('#panelTitle').textContent = title;
    const body = $('#panelBody');
    body.className = '';
    body.innerHTML = '';
    build(body);
    openSheet('#panel');
  }
  function refreshPanel(kind) {
    const panel = $('#panel');
    if (panel.hidden || panel.dataset.kind !== kind) return;
    const b = panelBuilders[kind];
    const body = $('#panelBody');
    const scroll = panel.querySelector('.sheet').scrollTop;
    body.innerHTML = '';
    b.build(body);
    panel.querySelector('.sheet').scrollTop = scroll;
  }

  function showPeople() {
    openPanel('people', roomInfo.name, (body) => {
      if (roomInfo.desc) el('p', { class: 'fine' }, body).textContent = roomInfo.desc;
      const ul = el('ul', { class: 'people' }, body);
      const row = (name, color, tag) => {
        const li = el('li', {}, ul);
        el('span', { class: 'av' }, li).style.background = color;
        el('span', {}, li).textContent = name;
        el('span', { class: 'tag' }, li).textContent = tag;
      };
      row(me.name + ' (you)', me.avatar.shirt, `${DEVICE} · ${me.muted ? 'muted' : 'mic on'}${me.cam ? ' · camera on' : ''}`);
      const link = (p) => {
        if (!window.RTCPeerConnection || (p.pc && p.pc.connectionState === 'connected')) return '';
        return linkDown(p) ? " · can't connect voice/camera" : ' · connecting voice/camera';
      };
      for (const p of peers.values()) row(p.info.name, p.info.color, `${p.info.device} · ${p.info.muted ? 'muted' : 'mic on'}${p.info.cam ? ' · camera on' : ''}${link(p)}`);
      el('p', { class: 'fine' }, body).textContent = `${notes.size} sticky note${notes.size === 1 ? '' : 's'} and ${items.size} object${items.size === 1 ? '' : 's'} in this room.`;
      if (window.VSNLook) {
        const gfx = el('div', { class: 'gfx' }, body);
        el('span', { class: 'label' }, gfx).textContent = 'Graphics';
        const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Graphics quality' }, gfx);
        [['detailed', 'Detailed'], ['fast', 'Fast']].forEach(([q, label]) => {
          const b = el('button', { type: 'button', 'aria-pressed': String(VSNLook.quality === q) }, seg);
          b.textContent = label;
          b.onclick = () => { VSNLook.setQuality(q); refreshPanel('people'); toast(q === 'fast' ? 'Fast graphics: shadows and reflections off for smoother motion on older devices.' : 'Detailed graphics: shadows and reflections on.'); };
        });
      }
      drawControl(body);
      devicesControl(body);
      if (me.isAdmin) heatControl(body);
      const actions = el('div', { class: 'actions' }, body);
      if (me.isAdmin) { const sb = el('button', { class: 'btn', type: 'button' }, actions); sb.textContent = 'Survey ranking board'; sb.onclick = openBoardPanel; }
      const av = el('button', { class: 'btn', type: 'button' }, actions);
      av.textContent = 'Customize avatar';
      av.onclick = openAvatarEditor;
      const a = el('a', { class: 'btn', href: `/api/rooms/${encodeURIComponent(ROOM)}/notes.csv`, download: '' }, actions);
      a.textContent = 'Download notes (CSV)';
      a.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;text-decoration:none';
      const leave = el('button', { class: 'btn', type: 'button' }, actions);
      leave.textContent = 'Switch room';
      leave.onclick = () => { joined = false; location.href = '/'; };
      if (roomInfo.mine || me.isAdmin) {
        const del = el('button', { class: 'btn danger', type: 'button' }, actions);
        del.textContent = 'Delete room';
        del.onclick = async () => {
          if (!confirm(`Delete the room "${roomInfo.name}" with all its notes and files? This cannot be undone.`)) return;
          const r = await fetch(`/api/rooms/${encodeURIComponent(ROOM)}`, { method: 'DELETE', headers: { 'X-Client-Key': KEY, 'X-Admin-Key': ADMIN } });
          if (!r.ok) toast((await r.json().catch(() => ({}))).error || 'Could not delete the room.', 4000);
        };
      }
    });
  }

  function devicesControl(body) {
    const box = el('div', { class: 'devices' }, body);
    el('span', { class: 'label' }, box).textContent = 'Your other devices';
    el('p', { class: 'fine' }, box).textContent = 'Open this link on your phone, headset or another browser and it will count as you there: you can move, replace or remove what you uploaded from any of them. Keep it to yourself.';
    const lb = el('div', { class: 'linkbox' }, box);
    const input = el('input', { readonly: '', value: `${location.origin}/?room=${encodeURIComponent(ROOM)}#me=${KEY}`, 'aria-label': 'Link for your other devices' }, lb);
    const copy = el('button', { class: 'btn', type: 'button' }, lb);
    copy.textContent = 'Copy';
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(input.value); } catch (e) { input.select(); document.execCommand && document.execCommand('copy'); }
      copy.textContent = 'Copied';
    };
    if (me.isAdmin) {
      const a = el('p', { class: 'fine' }, box);
      a.textContent = 'You are the admin on this device: you can change or remove anything in any room. ';
      const off = el('button', { type: 'button', class: 'linkish' }, a);
      off.textContent = 'Stop being admin here';
      off.onclick = () => { store.set('vsn.admin', ''); location.href = `/?room=${encodeURIComponent(ROOM)}`; };
    }
  }
  // ---------------- research heatmaps ----------------
  // The admin switches recording on per room: where people stand, and where they point their heads.
  // Everyone sees a "Recording" notice while it is on. Only the admin sees the controls and the maps.
  function setHeatRec(rec, admin, quiet) {
    const was = heatRec.pos || heatRec.gaze;
    heatRec = Object.assign({ pos: false, gaze: false, self: false }, rec || {});
    if (admin) heatAdmin = admin;
    const on = heatRec.pos || heatRec.gaze;
    const chip = $('#recChip');
    chip.hidden = !on;
    chip.title = on ? `Research recording is on in this room: ${recWhat()}, anonymously.` : '';
    if (on && !was && !quiet) toast(`Research recording on in this room: ${recWhat()} (anonymous).`, 5000);
    if (!on && was && !quiet) toast('Research recording is off.');
    syncGazeSampler();
    refreshPanel('people');
  }
  const recWhat = () => [heatRec.pos ? 'where people stand' : '', heatRec.gaze ? 'where people look' : ''].filter(Boolean).join(' and ');
  $('#recChip').addEventListener('click', () => toast(`This room is recording ${recWhat()} for research. It is anonymous: a random code is stored instead of your name.`, 6000));

  // Head direction: twice a second, a ray from the centre of the view. It only counts when the head
  // is fairly still (under 40 degrees a second) and the ray hits something within 8 m.
  let gazeTimer = null, gazePrev = null;
  const gazeRay = new THREE.Raycaster();
  gazeRay.far = 8;
  function syncGazeSampler() {
    const want = joined && heatRec.gaze && (!me.isAdmin || heatRec.self);
    if (want && !gazeTimer) { gazePrev = null; gazeTimer = setInterval(gazeSample, 500); }
    if (!want && gazeTimer) { clearInterval(gazeTimer); gazeTimer = null; }
  }
  const shown = (o) => { for (let x = o; x; x = x.parent) if (x.visible === false) return false; return true; };
  function gazeSample() {
    const cam = scene.camera;
    if (!cam || document.hidden) return;
    const o = cam.getWorldPosition(new THREE.Vector3());
    const d = cam.getWorldDirection(new THREE.Vector3());
    const now = performance.now();
    const prev = gazePrev;
    gazePrev = { d: d.clone(), t: now };
    if (!prev || now - prev.t > 2000) return;
    if (THREE.MathUtils.radToDeg(prev.d.angleTo(d)) / ((now - prev.t) / 1000) > 40) return;
    const targets = [];
    for (const rec of items.values()) if (rec.content && rec.data.kind !== 'portal') targets.push(rec.content.object3D);
    for (const n of notes.values()) targets.push(n.el.object3D);
    document.querySelectorAll('.pinnable').forEach((e) => targets.push(e.object3D));
    gazeRay.set(o, d);
    const hit = gazeRay.intersectObjects(targets, true).find((h) => shown(h.object) && !(h.object.userData && (h.object.userData.cutCap || h.object.userData.heat)));
    if (!hit) return;
    const msg = { type: 'heat-gaze', w: hit.point.toArray().map((v) => +v.toFixed(3)), at: o.toArray().map((v) => +v.toFixed(3)) };
    const owner = [...items.values()].find((r) => r.content && isInside(hit.object, r.content.object3D));
    const note = !owner && [...notes.values()].find((n) => isInside(hit.object, n.el.object3D));
    if (owner && owner.data.kind === 'pdf' && hit.uv) {
      Object.assign(msg, { t: 'pdf', id: owner.data.id, pg: owner.data.page || 1, u: +hit.uv.x.toFixed(4), v: +hit.uv.y.toFixed(4) });
    } else if (owner && owner.data.kind === 'model' && owner.size) {
      const lp = owner.content.object3D.worldToLocal(hit.point.clone());
      const cs = Math.max(owner.size.x, owner.size.y, owner.size.z) / 24;
      Object.assign(msg, { t: 'model', id: owner.data.id, cs: +cs.toPrecision(6), c: lp.toArray().map((v) => Math.floor(v / cs)) });
    } else msg.t = note ? 'note' : 'hall';
    send(msg);
  }
  const isInside = (o, root) => { for (let x = o; x; x = x.parent) if (x === root) return true; return false; };

  // Showing the maps (admin): positions as a glow on the floor; head direction as a glow on each
  // PDF page and as soft dots on models and in the hall. Colours: blue (little) to red (most).
  let heatView = 'off', heatTimer = null, heatObjs = [], heatData = null;
  function setHeatView(v) {
    heatView = v;
    clearInterval(heatTimer); heatTimer = null;
    if (v === 'off') { clearHeat(); heatData = null; return; }
    requestHeat();
    heatTimer = setInterval(requestHeat, 4000); // live while it is shown
  }
  const requestHeat = () => send({ type: 'heat-get' });
  function clearHeat() {
    for (const o of heatObjs) {
      if (o.parent) o.parent.remove(o);
      if (o.geometry) o.geometry.dispose();
      if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    }
    heatObjs = [];
  }
  function heatColor(t) { // 0..1 -> [r, g, b, a]
    const stops = [[0, [40, 90, 255, 0]], [0.15, [40, 90, 255, 0.45]], [0.35, [24, 192, 200, 0.6]], [0.55, [60, 200, 74, 0.7]], [0.78, [245, 208, 32, 0.8]], [1, [232, 69, 44, 0.88]]];
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const [t0, a] = stops[i - 1], [t1, b] = stops[i];
        const f = (t - t0) / (t1 - t0);
        return a.map((v, k) => v + (b[k] - v) * f);
      }
    }
    return stops[stops.length - 1][1];
  }
  // A blurred heat image from grid cells: cells = [[gx, gy, value]], grid w x h, image scale px per cell.
  function heatCanvas(cells, w, h, scale, max, radius) {
    const W = w * scale, H = h * scale, acc = new Float32Array(W * H);
    const r = Math.max(1, Math.round(radius * scale));
    for (const [gx, gy, val] of cells) {
      const cx = (gx + 0.5) * scale, cy = (gy + 0.5) * scale;
      for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(H, Math.ceil(cy + r)); y++) {
        for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(W, Math.ceil(cx + r)); x++) {
          const d2 = ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) / (r * r);
          if (d2 < 1) acc[y * W + x] += val * Math.exp(-3 * d2);
        }
      }
    }
    let top = 0;
    for (let i = 0; i < acc.length; i++) if (acc[i] > top) top = acc[i];
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d'), img = ctx.createImageData(W, H);
    for (let i = 0; i < acc.length; i++) {
      if (!acc[i]) continue;
      const [rr, gg, bb, aa] = heatColor(Math.sqrt(Math.min(1, acc[i] / (top || 1))));
      img.data[i * 4] = rr; img.data[i * 4 + 1] = gg; img.data[i * 4 + 2] = bb; img.data[i * 4 + 3] = aa * 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  function heatPlane(canvasEl, w, h) {
    const tex = new THREE.CanvasTexture(canvasEl);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.userData.heat = true; m.raycast = () => {};
    m.renderOrder = 3;
    heatObjs.push(m);
    return m;
  }
  let dotTex = null;
  function heatDots(points, size, onTop) { // points: [[x, y, z, t]] in the parent's space
    if (!dotTex) {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
      dotTex = new THREE.CanvasTexture(c);
    }
    const pos = new Float32Array(points.length * 3), col = new Float32Array(points.length * 4);
    points.forEach(([x, y, z, t], i) => {
      pos.set([x, y, z], i * 3);
      const [r, g, b, a] = heatColor(t);
      col.set([r / 255, g / 255, b / 255, Math.max(0.35, a)], i * 4);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
    const mat = new THREE.PointsMaterial({ size, map: dotTex.clone(), vertexColors: true, transparent: true, depthWrite: false, depthTest: !onTop, toneMapped: false, sizeAttenuation: true });
    mat.map.needsUpdate = true;
    const pts = new THREE.Points(geo, mat);
    pts.userData.heat = true; pts.raycast = () => {}; pts.renderOrder = 4; pts.frustumCulled = false;
    heatObjs.push(pts);
    return pts;
  }
  function drawHeat(m) {
    heatData = m;
    if (m.state) { heatAdmin = m.state; }
    clearHeat();
    if (heatView === 'pos') {
      const S = HALL.half, cell = m.cells.pos, n = Math.round(2 * S / cell);
      const cells = [];
      let max = 0;
      for (const [k, v] of Object.entries(m.pos)) {
        const [i, j] = k.split(',').map(Number);
        const gx = i + n / 2, gy = j + n / 2;
        if (gx >= 0 && gx < n && gy >= 0 && gy < n) { cells.push([gx, gy, v]); max = Math.max(max, v); }
      }
      heatData.max = max;
      if (cells.length) {
        const plane = heatPlane(heatCanvas(cells, n, n, 4, max, 2.2), 2 * S, 2 * S);
        plane.rotation.x = -Math.PI / 2;
        plane.position.y = 0.035;
        scene.object3D.add(plane);
      }
    } else if (heatView === 'gaze') {
      let max = 0;
      const bump = (v) => { if (v > max) max = v; };
      for (const doc of Object.values(m.pdf)) for (const pg of Object.values(doc)) Object.values(pg).forEach(bump);
      for (const mod of Object.values(m.model)) Object.values(mod.cells).forEach(bump);
      Object.values(m.world).forEach(bump);
      heatData.max = max;
      if (!max) { syncHeatText(); return; }
      const norm = (v) => Math.sqrt(v / max);
      for (const rec of items.values()) {
        const d = rec.data;
        if (d.kind === 'pdf' && m.pdf[d.id] && m.pdf[d.id][d.page || 1]) {
          const G = m.cells.pdf, cells = [];
          let top = 0;
          for (const [k, v] of Object.entries(m.pdf[d.id][d.page || 1])) { const [u, vv] = k.split(',').map(Number); cells.push([u, G - 1 - vv, v]); top = Math.max(top, v); }
          const pw = Number(rec.content.getAttribute('width')), ph = Number(rec.content.getAttribute('height'));
          const plane = heatPlane(heatCanvas(cells, G, G, 6, top, 2.5), pw, ph);
          plane.material.opacity = 0.35 + 0.65 * Math.sqrt(top / max); // fainter where fewer people looked overall
          const p = rec.content.object3D.position;
          plane.position.set(p.x, p.y, p.z + 0.006);
          rec.inner.object3D.add(plane);
        } else if (d.kind === 'model' && m.model[d.id] && rec.content) {
          const mod = m.model[d.id], cs = mod.cs;
          const pts = Object.entries(mod.cells).map(([k, v]) => { const [i, j, kk] = k.split(',').map(Number); return [(i + 0.5) * cs, (j + 0.5) * cs, (kk + 0.5) * cs, norm(v)]; });
          rec.content.object3D.add(heatDots(pts, cs * (d.s || 1) * 2.6, true)); // drawn over the model: hits sit on its surface
        }
      }
      const wc = m.cells.world;
      const wpts = Object.entries(m.world).map(([k, v]) => { const [i, j, kk] = k.split(',').map(Number); return [(i + 0.5) * wc, (j + 0.5) * wc, (kk + 0.5) * wc, norm(v)]; });
      if (wpts.length) scene.object3D.add(heatDots(wpts, wc * 2.2));
    }
    syncHeatText();
  }
  function heatStatusText() {
    const st = heatAdmin || { pos: false, gaze: false, n: { pos: 0, gaze: 0 } };
    const on = st.pos || st.gaze;
    return `${on ? `Recording since ${new Date(st.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. ` : 'Not recording. '}`
      + `Saved so far: ${fmtDur(st.n.pos)} of positions (person-seconds) and ${st.n.gaze} head-direction samples. Everyone sees a "Recording" notice while it is on.`;
  }
  const heatMaxText = () => (heatData && heatData.max ? (heatView === 'pos' ? `most: ${fmtDur(heatData.max)} in one spot` : `most: ${heatData.max} looks at one spot`) : 'no data yet');
  function syncHeatText() {
    const s1 = document.querySelector('#heatStatus'), s2 = document.querySelector('#heatMax');
    if (s1) s1.textContent = heatStatusText();
    if (s2) s2.textContent = heatMaxText();
  }
  function fmtDur(sec) { return sec >= 3600 ? `${(sec / 3600).toFixed(1)} h` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec} s`; }
  function heatControl(body) {
    const st = heatAdmin || { pos: false, gaze: false, self: false, n: { pos: 0, gaze: 0 } };
    const box = el('div', { class: 'heatctl' }, body);
    el('span', { class: 'label' }, box).textContent = 'Research heatmaps (only you see these controls)';
    const sw = (label, key) => {
      const l = el('label', { class: 'check switch' }, box);
      const i = el('input', { type: 'checkbox' }, l);
      i.checked = !!st[key];
      l.appendChild(document.createTextNode(' ' + label));
      i.onchange = () => send({ type: 'heat-control', [key]: i.checked });
    };
    sw('Record where people stand', 'pos');
    sw('Record where people point their heads', 'gaze');
    sw('Include my own movement', 'self');
    el('p', { class: 'fine', id: 'heatStatus' }, box).textContent = heatStatusText();
    const show = el('div', { class: 'gfx' }, box);
    el('span', { class: 'label' }, show).textContent = 'Show on the map';
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Heatmap shown' }, show);
    [['off', 'Off'], ['pos', 'Standing'], ['gaze', 'Looking']].forEach(([v, label]) => {
      const b = el('button', { type: 'button', 'aria-pressed': String(heatView === v) }, seg);
      b.textContent = label;
      b.onclick = () => { setHeatView(v); refreshPanel('people'); };
    });
    if (heatView !== 'off') {
      el('div', { class: 'heat-legend' }, box);
      const row = el('div', { class: 'heat-legend-row' }, box);
      el('span', {}, row).textContent = 'less';
      el('span', { id: 'heatMax' }, row).textContent = heatMaxText();
    }
    const actions = el('div', { class: 'actions' }, box);
    const dl = el('button', { class: 'btn', type: 'button' }, actions);
    dl.textContent = 'Download data (CSV)';
    dl.onclick = async () => {
      const r = await fetch(`/api/rooms/${encodeURIComponent(ROOM)}/heat.csv`, { headers: { 'X-Admin-Key': ADMIN } });
      if (!r.ok) return toast('Could not download the heatmap data.', 4000);
      const url = URL.createObjectURL(await r.blob());
      const a = el('a', { href: url, download: `heatmap-${ROOM}.csv` }, document.body);
      a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    };
    const wipe = el('button', { class: 'btn danger', type: 'button' }, actions);
    wipe.textContent = 'Wipe heatmaps';
    wipe.onclick = () => {
      if (!confirm(`Delete all heatmap data recorded in "${roomInfo.name}" (both maps and the CSV)? This cannot be undone.`)) return;
      send({ type: 'heat-wipe' });
    };
  }

  const DEVICE_NAME = { headset: 'headset', phone: 'phone or tablet', desktop: 'computer' }[DEVICE];
  function drawControl(body) {
    const box = el('div', { class: 'drawdist' }, body);
    const head = el('div', { class: 'adj-row' }, box);
    el('span', { class: 'label' }, head).textContent = 'Model draw distance';
    const val = el('span', { class: 'val' }, head);
    const ctl = el('div', { class: 'adj-ctl' }, box);
    const idx = () => { const i = DRAW_STEPS.indexOf(drawDist); if (i >= 0) return i; if (!drawDist) return DRAW_STEPS.length - 1; let k = 0; DRAW_STEPS.forEach((m, j) => { if (m && Math.abs(m - drawDist) < Math.abs(DRAW_STEPS[k] - drawDist)) k = j; }); return k; };
    const range = el('input', { type: 'range', min: '0', max: String(DRAW_STEPS.length - 1), step: '1', 'aria-label': 'Model draw distance' }, ctl);
    const note = el('p', { class: 'fine' }, box);
    const def = el('button', { type: 'button', class: 'linkish' }, note);
    const show = () => {
      val.textContent = fmtDraw(drawDist);
      range.value = String(idx());
      range.setAttribute('aria-valuetext', fmtDraw(drawDist));
      note.firstChild.textContent = `Models, and parts of big models, farther away than this are hidden to keep things smooth. Default on this ${DEVICE_NAME}: ${fmtDraw(DRAW_DEFAULT)}.`;
      def.hidden = drawDist === DRAW_DEFAULT;
    };
    note.insertBefore(document.createTextNode(''), def);
    def.textContent = 'Use the default';
    range.addEventListener('input', () => { setDrawDistance(DRAW_STEPS[+range.value]); show(); });
    def.onclick = () => { setDrawDistance(DRAW_DEFAULT); show(); };
    show();
  }

  // ---------------- survey ranking board ----------------
  // A two-sided display standing in the open middle of the hall, showing the groups ranked by their
  // Microsoft Forms (or Google Forms) scores. The admin uploads the results export (People >
  // Survey ranking board); everyone in the room sees the board, in VR too.
  let board = null, boardAdminData = null, boardEl = null, boardCanvas = null, boardTex = null;
  const BOARD_HOME = [0, -6, 0]; // x, z, turn (degrees): mid-hall, facing the entrance
  const BOARD = { w: 6.4, h: 3.6, bottom: 1.5 };
  function ensureBoard() {
    if (boardEl) return;
    boardEl = el('a-entity', { class: 'score-board' }, scene);
    const g = new THREE.Group();
    boardCanvas = document.createElement('canvas'); boardCanvas.width = 2048; boardCanvas.height = 1152;
    boardTex = new THREE.CanvasTexture(boardCanvas); boardTex.colorSpace = THREE.SRGBColorSpace; boardTex.anisotropy = 8;
    const dark = new THREE.MeshStandardMaterial({ color: '#262b33', roughness: 0.5, metalness: 0.3 });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(BOARD.w + 0.24, BOARD.h + 0.24, 0.16), dark);
    frame.position.y = BOARD.bottom + BOARD.h / 2; g.add(frame);
    const scr = new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false });
    for (const side of [1, -1]) { // the same picture on both faces
      const m = new THREE.Mesh(new THREE.PlaneGeometry(BOARD.w, BOARD.h), scr);
      m.position.set(0, BOARD.bottom + BOARD.h / 2, side * 0.085);
      if (side < 0) m.rotation.y = Math.PI;
      g.add(m);
    }
    for (const x of [-BOARD.w / 2 + 0.5, BOARD.w / 2 - 0.5]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, BOARD.bottom, 0.14), dark); post.position.set(x, BOARD.bottom / 2, 0); g.add(post);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 1.2), dark); foot.position.set(x, 0.03, 0); g.add(foot);
    }
    g.traverse((o) => { if (o.isMesh && o.material === dark) { o.castShadow = true; o.receiveShadow = true; } });
    boardEl.setObject3D('mesh', g);
    vuiLive.add({ draw: drawBoard }); // redraw once the lettering font has loaded
  }
  function renderBoard() {
    if (!board || !board.show) { if (boardEl) boardEl.setAttribute('visible', false); return; }
    ensureBoard();
    const [x, z, ry] = board.pos || BOARD_HOME;
    boardEl.object3D.position.set(x, 0, z);
    boardEl.object3D.rotation.set(0, THREE.MathUtils.degToRad(ry), 0);
    boardEl.setAttribute('visible', true);
    drawBoard();
    if (window.VSNLook) VSNLook.refreshShadows();
  }
  const fmtScore = (v) => (Math.abs(v - Math.round(v)) < 0.005 ? String(Math.round(v)) : v.toFixed(Math.abs(v) < 10 ? 2 : 1));
  function drawBoard() {
    if (!boardCanvas || !board) return;
    const ctx = boardCanvas.getContext('2d'), W = 2048, H = 1152, F = UI.font;
    const bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#17233d'); bg.addColorStop(1, '#0f1729');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#2f6fc4'; ctx.fillRect(0, 0, W, 12);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff'; ctx.font = `700 76px ${F}`;
    ctx.fillText(fitText(ctx, board.title || 'Group rankings', W - 160), 80, 118);
    const when = board.at ? new Date(board.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    ctx.fillStyle = '#a9b6cc'; ctx.font = `500 34px ${F}`;
    ctx.fillText(`Ranked by ${board.metric === 'avg' ? 'average score per response' : 'total score'}  ·  ${board.responses} response${board.responses === 1 ? '' : 's'}${when ? `  ·  updated ${when}` : ''}`, 82, 172);
    const rows = board.rows.slice(0, 15);
    if (!rows.length) {
      ctx.fillStyle = '#d7deea'; ctx.font = `600 56px ${F}`; ctx.textAlign = 'center';
      ctx.fillText('Waiting for responses', W / 2, H / 2 + 40);
      boardTex.needsUpdate = true; return;
    }
    const key = board.metric === 'avg' ? 'avg' : 'total';
    const top = Math.max(...rows.map((r) => r[key]), 1e-9);
    const y0 = 220, avail = H - y0 - (board.groups > rows.length ? 70 : 30);
    const rh = Math.min(118, avail / rows.length);
    const MEDAL = ['#f2b705', '#c9d1db', '#d08a4b'];
    const barX = 780, barMax = W - barX - 300;
    rows.forEach((r, i) => {
      const cy = y0 + rh * (i + 0.5);
      if (i % 2 === 0) { ctx.fillStyle = 'rgba(255,255,255,0.035)'; ctx.fillRect(48, cy - rh / 2, W - 96, rh); }
      const rad = rh * 0.32;
      ctx.beginPath(); ctx.arc(130, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = r.rank <= 3 ? MEDAL[r.rank - 1] : '#2a3a5c'; ctx.fill();
      ctx.fillStyle = r.rank <= 3 ? '#17233d' : '#ffffff'; ctx.font = `700 ${Math.round(rh * 0.36)}px ${F}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(r.rank), 130, cy + 2);
      ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `${r.rank === 1 ? 700 : 600} ${Math.round(rh * 0.42)}px ${F}`;
      ctx.fillText(fitText(ctx, r.group, barX - 230), 200, cy + 2);
      const bw = Math.max(8, (r[key] / top) * barMax), bh = rh * 0.46;
      const grad = ctx.createLinearGradient(barX, 0, barX + bw, 0);
      if (r.rank === 1) { grad.addColorStop(0, '#d99a00'); grad.addColorStop(1, '#f6c845'); } else { grad.addColorStop(0, '#2560ad'); grad.addColorStop(1, '#4d8fe0'); }
      rrect(ctx, barX, cy - bh / 2, bw, bh, bh / 2); ctx.fillStyle = grad; ctx.fill();
      ctx.textAlign = 'right'; ctx.fillStyle = '#ffffff'; ctx.font = `700 ${Math.round(rh * 0.4)}px ${F}`;
      ctx.fillText(fmtScore(r[key]), W - 150, cy + 2);
      ctx.fillStyle = '#8f9db6'; ctx.font = `500 ${Math.round(rh * 0.26)}px ${F}`;
      ctx.fillText(`(${r.n})`, W - 70, cy + 2);
    });
    ctx.textBaseline = 'alphabetic';
    if (board.groups > rows.length) { ctx.fillStyle = '#8f9db6'; ctx.font = `500 32px ${F}`; ctx.textAlign = 'left'; ctx.fillText(`+ ${board.groups - rows.length} more groups`, 82, H - 34); }
    ctx.textAlign = 'right'; ctx.fillStyle = '#6f7d96'; ctx.font = `500 26px ${F}`; ctx.fillText('(responses)', W - 48, 172);
    boardTex.needsUpdate = true;
  }

  // -- the admin's panel
  async function uploadBoardFile(file) {
    if (!file) return;
    toast(`Reading "${file.name}"...`);
    try {
      const r = await fetch(`/api/rooms/${encodeURIComponent(ROOM)}/scores?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Admin-Key': ADMIN }, body: file });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return toast(data.error || `Could not read that file (${r.status}).`, 7000);
      toast(`Ranked ${data.groups} group${data.groups === 1 ? '' : 's'} from ${data.responses} response${data.responses === 1 ? '' : 's'}.`, 4000);
    } catch (e) { toast('Upload failed. Check your connection and try again.', 5000); }
  }
  function openBoardPanel() {
    if (!me.isAdmin) return toast('Only the admin can set up the ranking board.');
    openPanel('board', 'Survey ranking board', (body) => {
      el('p', { class: 'fine' }, body).textContent = 'Ranks the groups from your survey responses on a display in the middle of the hall that everyone in the room sees (in VR too). In Microsoft Forms open Responses, then "Open results in Excel" (or ... > Download a copy) and upload that file here. Upload a newer export any time to update the board. Names, emails, times and comments are not kept.';
      const up = el('div', { class: 'actions' }, body);
      const pick = el('input', { type: 'file', accept: '.xlsx,.csv', hidden: '' }, up);
      const ub = el('button', { type: 'button', class: 'btn primary' }, up);
      ub.textContent = boardAdminData ? 'Upload a newer export' : 'Upload Forms results (.xlsx or .csv)';
      ub.onclick = () => pick.click();
      pick.onchange = () => { uploadBoardFile(pick.files[0]); pick.value = ''; };
      const b = boardAdminData;
      if (!b) return;
      const c = b.config, R = b.ranking;
      el('p', { class: 'fine' }, body).textContent = `${b.file} · uploaded ${new Date(b.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${R.responses} responses counted · ${R.rows.length} groups`;
      const set = (patch) => send({ type: 'board-config', ...patch });
      const box = el('div', { class: 'heatctl boardctl' }, body);
      el('span', { class: 'label' }, box).textContent = 'Board title';
      const ti = el('input', { type: 'text', maxlength: '60', value: c.title || 'Group rankings', 'aria-label': 'Board title' }, box);
      ti.style.width = '100%';
      ti.onchange = () => set({ title: ti.value });
      const seg = (label, opts, cur, fn) => {
        const g = el('div', { class: 'gfx' }, box);
        el('span', { class: 'label' }, g).textContent = label;
        const s = el('div', { class: 'seg', role: 'group', 'aria-label': label }, g);
        opts.forEach(([v, l]) => { const bt = el('button', { type: 'button', 'aria-pressed': String(cur === v) }, s); bt.textContent = l; bt.onclick = () => fn(v); });
      };
      seg('Rank by', [['total', 'Total score'], ['avg', 'Average per response']], c.metric === 'avg' ? 'avg' : 'total', (v) => set({ metric: v }));
      el('p', { class: 'fine' }, box).textContent = 'Total favours groups that received more responses; the average is fairer when the numbers differ.';
      seg('The survey has', [['long', 'A question naming the group'], ['wide', 'One question per group']], c.layout, (v) => set({ layout: v }));
      if (c.layout !== 'wide') {
        const g = el('div', { class: 'gfx' }, box);
        el('span', { class: 'label' }, g).textContent = 'Question that names the group';
        const sel = el('select', { 'aria-label': 'Group question' }, g);
        b.heads.forEach((h, j) => { const o = el('option', { value: String(j) }, sel); o.textContent = h.slice(0, 80); if (j === c.group) o.selected = true; });
        sel.onchange = () => set({ group: Number(sel.value), scores: (c.scores || []).filter((j) => j !== Number(sel.value)) });
      }
      el('span', { class: 'label' }, box).textContent = c.layout === 'wide' ? 'Rating questions (each names its group)' : 'Rating questions added up for the score';
      b.heads.forEach((h, j) => {
        if (b.kinds[j] !== 'score' || (c.layout !== 'wide' && j === c.group)) return;
        const l = el('label', { class: 'check' }, box);
        const i = el('input', { type: 'checkbox' }, l);
        i.checked = (c.scores || []).includes(j);
        l.appendChild(document.createTextNode(' ' + h.slice(0, 90)));
        i.onchange = () => set({ scores: i.checked ? [...(c.scores || []), j] : (c.scores || []).filter((x) => x !== j) });
      });
      const sw = el('label', { class: 'check switch' }, box);
      const si = el('input', { type: 'checkbox' }, sw); si.checked = c.show !== false;
      sw.appendChild(document.createTextNode(' Show the board in the hall'));
      si.onchange = () => set({ show: si.checked });
      const acts = el('div', { class: 'actions' }, box);
      const mv = el('button', { type: 'button', class: 'btn' }, acts); mv.textContent = 'Move it in front of me';
      mv.onclick = () => { const f = viewerFrame(7); set({ pos: [f.p[0], f.p[2], f.ry], show: true }); };
      const home = el('button', { type: 'button', class: 'btn' }, acts); home.textContent = 'Back to the middle';
      home.onclick = () => set({ pos: null });
      const rm = el('button', { type: 'button', class: 'btn danger' }, acts); rm.textContent = 'Remove the results';
      rm.onclick = () => { if (confirm('Remove the survey results and the board for everyone?')) send({ type: 'board-clear' }); };
      // the ranking itself, so it can be checked before (or without) showing it
      const ul = el('ul', { class: 'objs' }, body);
      R.rows.forEach((r) => {
        const li = el('li', {}, ul);
        const head = el('div', { class: 'head' }, li);
        el('b', {}, head).textContent = `${r.rank}. ${r.group}`;
        el('span', { class: 'meta' }, head).textContent = c.metric === 'avg' ? `${fmtScore(r.avg)} avg` : `${fmtScore(r.total)} total`;
        el('div', { class: 'meta' }, li).textContent = `Total ${fmtScore(r.total)} · average ${fmtScore(r.avg)} per response · ${r.n} response${r.n === 1 ? '' : 's'}`;
      });
      if (!R.rows.length) el('p', { class: 'empty' }, body).textContent = 'No group could be scored with these settings: check the group question and the rating questions above.';
    });
  }

  function showObjects() {
    openPanel('objects', 'Objects in this room', (body) => {
      if (!items.size) {
        el('p', { class: 'empty' }, body).textContent = 'Nothing uploaded yet. Each of the 15 booths holds 1 model and 3 PDFs. Use "+ Add" at a booth or the button below.';
      }
      const ul = el('ul', { class: 'objs' }, body);
      const order = [...items.values()].sort((a, b) => (a.data.booth || 99) - (b.data.booth || 99) || String(a.data.slot).localeCompare(String(b.data.slot)));
      for (const rec of order) {
        const d = rec.data;
        const li = el('li', {}, ul);
        const head = el('div', { class: 'head' }, li);
        el('b', {}, head).textContent = itemTitle(d);
        let info;
        if (d.kind === 'portal') info = 'Doorway to another room';
        else if (d.kind === 'pdf') info = `PDF · ${rec.pages ? `page ${d.page} of ${rec.pages}` : 'loading'}`;
        else if (rec.size) {
          const s = d.s || 1;
          info = `3D model · ${(rec.size.x * s).toFixed(1)} x ${(rec.size.z * s).toFixed(1)} x ${(rec.size.y * s).toFixed(1)} m · ${Math.abs(s - 1) < 1e-4 ? 'real scale' : `scale ${s < 1 ? '1:' + +(1 / s).toPrecision(3) : s.toPrecision(3) + 'x'}`}`;
        } else info = '3D model · loading';
        if (rec.cull && rec.cull.hidden) info += ` · hidden, farther than ${fmtDraw(drawDist)}`;
        if (rec.anim) info += ` · ${rec.anim.clips.length} animation${rec.anim.clips.length > 1 ? 's' : ''}`;
        if (rec.stats) info += ` · ${fmtK(rec.stats.tris)} triangles, ${rec.stats.parts} part${rec.stats.parts === 1 ? '' : 's'}${rec.merge ? ` (merged from ${rec.merge.before})` : ''}${rec.stats.texMB >= 16 ? `, ${rec.stats.texMB} MB of textures` : ''}${rec.stats.heavy ? ' · heavy for headsets' : ''}`;
        el('span', { class: 'meta' }, head).textContent = d.booth ? `Booth ${d.booth}` : d.author;
        el('div', { class: 'meta' }, li).textContent = d.kind === 'portal' ? info : `${info} · ${fmtMB(d.size || 0)} · ${d.author}`;
        const tools = el('div', { class: 'tools' }, li);
        const tool = (label, fn, cls, aria) => { const b = el('button', { type: 'button', class: cls || '', 'aria-label': aria || label }, tools); b.textContent = label; b.onclick = fn; return b; };
        if (d.kind === 'portal') tool('Enter room', () => enterPortal(d.id));
        tool('Go to', () => { closeSheet('#panel'); goTo(d.id); });
        if (d.kind !== 'portal') tool('Move, rotate or resize', () => { closeSheet('#panel'); openAdjust(d.id); });
        else tool('Bring here', () => { bringHere(d.id); });
        if (d.kind === 'pdf') { tool('Prev page', () => turnPage(d.id, -1)); tool('Next page', () => turnPage(d.id, 1)); }
        if (canManage(d) && d.kind !== 'portal') tool('Replace', () => { closeSheet('#panel'); openUpload({ replace: d.id }); });
        if (canManage(d)) tool('Remove', () => deleteItem(d.id), 'danger');
        else el('p', { class: 'fine' }, li).textContent = NOT_YOURS;
      }
      const usedMB = [...items.values()].reduce((a, r) => a + (r.data.size || 0), 0) / 1048576;
      if (config.maxRoomMB) {
        const st = el('p', { class: 'fine' }, body);
        st.textContent = `Room storage: ${Math.round(usedMB)} MB of ${Math.round(config.maxRoomMB)} MB used by uploaded files.`;
      }
      const actions = el('div', { class: 'actions' }, body);
      actions.style.marginTop = '14px';
      const add = el('button', { class: 'btn primary', type: 'button' }, actions);
      add.textContent = 'Upload a model or PDF';
      add.onclick = () => { closeSheet('#panel'); openUpload(); };
      const portal = el('button', { class: 'btn', type: 'button' }, actions);
      portal.textContent = 'Add room shortcut';
      portal.onclick = showShortcut;
      const site = el('button', { class: 'btn', type: 'button' }, actions);
      site.textContent = 'Site objects (cranes, trailers...)';
      site.onclick = openSiteKit;
      if (me.isAdmin) { const sb = el('button', { class: 'btn', type: 'button' }, actions); sb.textContent = 'Survey ranking board'; sb.onclick = openBoardPanel; }
    });
  }

  function showShare() {
    const link = `${location.origin}/?room=${encodeURIComponent(ROOM)}`;
    openPanel('share', 'Invite people', (body) => {
      el('p', { class: 'fine' }, body).textContent = `Anyone with this link can join "${roomInfo.name}" from a computer, phone, or VR headset browser.`;
      const box = el('div', { class: 'linkbox' }, body);
      const input = el('input', { readonly: '', value: link }, box);
      const copy = el('button', { class: 'btn', type: 'button' }, box);
      copy.textContent = 'Copy';
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(link); } catch (e) { input.select(); document.execCommand && document.execCommand('copy'); }
        copy.textContent = 'Copied';
      };
      if (navigator.share) {
        const s = el('button', { class: 'btn primary', type: 'button' }, body);
        s.textContent = 'Share...';
        s.style.width = '100%';
        s.onclick = () => navigator.share({ title: `Join "${roomInfo.name}" in VR Sticky Notes`, url: link }).catch(() => {});
      }
    });
  }

  function showHelp() {
    openPanel('help', 'Controls', (body) => {
      body.className = 'panel-text';
      body.innerHTML = `
        <h4>Leave a note</h4><p>Tap, click, point at, or gaze at a pin board, a model, or a PDF page. Notes on a model move with it. Notes on a PDF belong to the page they were placed on. Tap a note to vote (+1), edit, or delete it.</p>
        <h4>Models and documents</h4><p>Use the upload button to add a .glb, .gltf or .obj model, or a PDF. Open <b>Objects</b> to move, turn, resize or delete them. Turn PDF pages with the buttons under the page.</p>
        <h4>Move</h4><p>Phone and tablet: left stick to move, right stick to look around, or turn your phone to look (the phone button at the top switches this off). <b>Run</b> switches sprinting on and off and <b>Jump</b> jumps. Computer: WASD or arrow keys, drag to look, Q / E to turn, hold Shift to sprint, Space to jump. Headset: left stick walks (click it to sprint), right stick turns (click it to jump), or point at the floor and pull the trigger. Everyone sees your avatar walk, run and jump with you.</p>
        <h4>Camera</h4><p>Tap <b>Camera</b> in the bottom bar to share your webcam. Your picture appears on a small screen above your avatar for everyone in the room, and a preview shows top left. Tap it again to stop. It is off when you join.</p>
        <h4>Talk</h4><p>Use the mic button (or A / X on a Quest controller). Voices are louder when people stand closer. A green ring shows who is talking.</p>
        <h4>Booth forms</h4><p>Each booth can link to a Google Form or a Microsoft Form, for example a feedback or peer review form. Press <b>+ Form link</b> on the post at the left of the booth entrance and paste the form's share link (Google Forms: Send, then the link tab; Microsoft Forms: Collect responses, then Copy link). Visitors press the green sign to open the form in a new tab; in a headset this leaves VR. The room creator can put one link on every booth. To know which booth each answer is about, make a pre-filled link (both Google Forms and Microsoft Forms can) with <b>{booth}</b> as the answer to a text question: it is replaced with the booth number.</p>
        <h4>Fly</h4><p>Press <b>Fly</b> to float freely: you move in the direction you look, including up and down. Computer: WASD, Space to rise, Shift to sink, F to toggle. Phone: the left stick flies where you look, hold the arrow buttons to rise or sink. Headset: left stick flies where you look, right stick up / down rises and sinks, B toggles. Cardboard: turn Fly on before entering VR, then aim at the sky and press the button. On a computer or in VR, click or aim at the floor to land; turning Fly off always brings you down.</p>
        <h4>Site objects</h4><p>Try out a site layout on a model with miniature tower cranes, mobile cranes, site office trailers, dump trucks, fences, gates, an entrance sign and traffic cones. In a Quest headset press <b>Y</b> (left controller) for the list; on a computer or phone open <b>Objects &gt; Site objects</b>. Pick one, then point at the model and pull the trigger (or click): it stands on that spot, facing you, at real size for the model's scale, and moves and scales with the model. Keep pulling to place more; press Y (or Esc) when done. Click a placed object to move, turn, resize or remove it.</p>
        <h4>Grabbing in VR</h4><p>Point at a model or site object and squeeze the grip: it follows your hand and turns every way your hand turns. That hand's thumbstick pushes it away or pulls it closer (up / down) and spins it (left / right). Squeeze both grips to scale it and turn it with both hands. <b>Stand upright</b> in its menu takes away any tilt; <b>Reset position</b> puts a model back on its booth stand.</p>
        <h4>Room shortcuts</h4><p>In <b>Objects</b>, choose <b>Add room shortcut</b> to create a new room (or link an existing one). A doorway appears in front of you. Go through it by tapping, clicking, or pointing at it. You stay in VR when you switch rooms.</p>
        <h4>VR</h4><p>Press the VR button at the bottom right. In Cardboard, aim the ring in the middle of your view and press the Cardboard button: on the floor to walk there, on a surface to leave a note, or on a button or doorway to use it. Turn by turning your head.</p>`;
    });
  }

  // Ignore the click that ends a drag-to-look.
  let downAt = null; let dragged = false;
  window.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY }; dragged = false; }, true);
  window.addEventListener('pointermove', (e) => { if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 8) dragged = true; }, true);
  window.addEventListener('pointerup', () => { downAt = null; }, true);
  function fromDrag(e) {
    const c = e && e.detail && e.detail.cursorEl;
    return dragged && (!c || c === scene);
  }

  // "+" button: note wherever the centre of the screen points.
  const centerRay = new THREE.Raycaster();
  function addAtCenter() {
    const targets = [];
    document.querySelectorAll('.pinnable, .item-surface:not(.portal-surface)').forEach((n) => { if (n.object3D && n.getAttribute('visible') !== false) targets.push(n.object3D); });
    centerRay.setFromCamera({ x: 0, y: 0 }, scene.camera);
    centerRay.far = 80;
    const hit = centerRay.intersectObjects(targets, true)[0];
    if (!hit) {
      $('#crosshair').classList.add('show');
      setTimeout(() => $('#crosshair').classList.remove('show'), 2500);
      return toast('Aim the centre of the screen at a board, model or PDF, then press + again. Or just tap it.', 3500);
    }
    let itemId = null;
    for (const [id, rec] of items) {
      let o = hit.object; let found = false;
      while (o) { if (o === rec.root.object3D) { found = true; break; } o = o.parent; }
      if (found) { itemId = id; break; }
    }
    const place = placementFromHit(hit);
    if (place) startNoteAt(place, itemId);
  }

  // ---------------- VR keyboard & note panel ----------------
  let vrKb = null; let vrPanel = null;

  function inFrontOfViewer(entity, dist, dy) {
    const cam = scene.camera;
    const pos = cam.getWorldPosition(new THREE.Vector3());
    const dir = cam.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    const p = pos.clone().addScaledVector(dir, dist);
    p.y = pos.y + dy;
    entity.object3D.position.copy(p);
    entity.object3D.lookAt(pos.x, p.y, pos.z);
  }

  // A flat 3D button. Its label is sized to fit inside the button: charSize is the width of
  // one character in metres, and long labels shrink so they never spill past the edges.
  // ---------------- VR interface pieces ----------------
  // Panels, buttons and labels in VR are drawn onto small images with the same font, colours and
  // rounded shapes as the on-screen interface (Archivo on frosted white, white buttons with a
  // hairline border, blue primary buttons, red for removing), instead of 3D text on dark squares.
  const UI = {
    font: '"Archivo", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    ink: '#262b33', ink2: '#4b5360', steel: '#6f7782', blue: '#2f6fc4', blueDark: '#2560ad', blueInk: '#1f4f92',
    wash: '#e4edf9', danger: '#b4373f', dangerWash: '#fbe9ea', panel: 'rgba(249, 250, 252, 0.97)', hairline: 'rgba(38, 43, 51, 0.16)',
    PX: 1400 // image pixels per metre: sharp at arm's length in a Quest 3
  };
  const vuiLive = new Set();
  if (document.fonts && document.fonts.load) {
    Promise.all(['500 32px Archivo', '600 32px Archivo', '700 32px Archivo'].map((f) => document.fonts.load(f).catch(() => {})))
      .then(() => vuiLive.forEach((c) => c.draw()));
  }
  function rrect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function wrapCanvas(ctx, text, maxW) {
    const out = [];
    String(text).split('\n').forEach((para) => {
      const words = para.split(/(\s+)/);
      let line = '';
      for (const w of words) {
        const t = line + w;
        if (ctx.measureText(t).width > maxW && line.trim()) { out.push(line.trimEnd()); line = w.trimStart(); }
        else line = t;
      }
      out.push(line.trimEnd());
    });
    return out;
  }
  // Button looks. 'solid' uses its own fill (booth signs, colour swatches).
  const BTN = {
    default: { fill: '#ffffff', edge: UI.hairline, ink: UI.ink, hFill: '#eef3fb', hEdge: UI.blue, hInk: UI.blueInk },
    primary: { fill: UI.blue, edge: UI.blue, ink: '#ffffff', hFill: UI.blueDark, hEdge: UI.blueDark, hInk: '#ffffff' },
    danger: { fill: '#ffffff', edge: 'rgba(180, 55, 63, 0.4)', ink: UI.danger, hFill: UI.dangerWash, hEdge: UI.danger, hInk: UI.danger },
    on: { fill: UI.wash, edge: UI.blue, ink: UI.blueInk, hFill: '#d6e4f7', hEdge: UI.blue, hInk: UI.blueInk },
    disabled: { fill: '#eceef0', edge: 'rgba(38, 43, 51, 0.08)', ink: '#8a929c', hFill: '#eceef0', hEdge: 'rgba(38, 43, 51, 0.08)', hInk: '#8a929c' }
  };
  AFRAME.registerComponent('vui', {
    schema: {
      kind: { default: 'text' }, // text | button | panel | slider
      value: { default: 0 }, // slider: 0..1
      w: { default: 0.3 }, h: { default: 0.07 },
      label: { default: '' }, sub: { default: '' },
      variant: { default: 'default' }, fill: { default: '' }, hover: { default: '' }, ink: { default: '' },
      size: { default: 0.026 }, weight: { default: 600 }, color: { default: '' },
      align: { default: 'left' }, anchor: { default: 'center' }, bg: { default: '' }, top: { default: false }
    },
    init() {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d');
      this.tex = new THREE.CanvasTexture(this.canvas);
      this.tex.colorSpace = THREE.SRGBColorSpace;
      this.tex.anisotropy = 4;
      this.mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false, depthWrite: false });
      this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
      this.hovered = false;
      this.el.setObject3D('mesh', this.mesh);
      if (this.data.kind === 'button' || this.data.kind === 'slider') {
        this.el.addEventListener('mouseenter', () => { this.hovered = true; this.draw(); });
        this.el.addEventListener('mouseleave', () => { this.hovered = false; if (!this.held) this.draw(); });
      }
      vuiLive.add(this);
    },
    update() {
      const solid = this.data.kind !== 'text' && !this.data.top;
      this.mat.depthTest = !this.data.top;
      // panels and buttons hide whatever is behind them; their see-through rounded corners don't
      this.mat.depthWrite = solid;
      this.mat.alphaTest = solid ? 0.02 : 0;
      this.mat.needsUpdate = true;
      this.mesh.renderOrder = this.data.top ? 999 : this.data.kind === 'panel' ? 1 : 2;
      this.draw();
    },
    remove() { vuiLive.delete(this); this.tex.dispose(); this.mat.dispose(); this.mesh.geometry.dispose(); this.el.removeObject3D('mesh'); },
    draw() {
      const d = this.data, ctx = this.ctx, PX = UI.PX;
      const font = (size, weight) => `${weight} ${Math.round(size * PX)}px ${UI.font}`;
      let w = d.w, h = d.h;
      if (d.kind === 'text') { // height follows the wrapped text
        ctx.font = font(d.size, d.weight);
        const pad = d.bg ? 0.016 : 0.002;
        const lines = wrapCanvas(ctx, d.label, (w - pad * 2) * PX);
        h = lines.length * d.size * 1.32 + pad * 2;
        this.lines = lines; this.pad = pad;
      }
      const cw = Math.max(8, Math.min(2048, Math.round(w * PX))), ch = Math.max(8, Math.min(2048, Math.round(h * PX)));
      const sx = cw / (w * PX), sy = ch / (h * PX);
      if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; this.tex.dispose(); }
      ctx.setTransform(sx, 0, 0, sy, 0, 0);
      ctx.clearRect(0, 0, w * PX, h * PX);
      const W = w * PX, H = h * PX;
      if (d.kind === 'panel') {
        rrect(ctx, 2, 2, W - 4, H - 4, 0.024 * PX);
        ctx.fillStyle = UI.panel; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(38, 43, 51, 0.10)'; ctx.stroke();
        const padX = 0.04 * PX;
        ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
        ctx.fillStyle = UI.ink; ctx.font = font(0.032, 700);
        ctx.fillText(fitText(ctx, d.label, W - padX * 2), padX, 0.062 * PX);
        if (d.sub) { ctx.fillStyle = UI.steel; ctx.font = font(0.022, 500); ctx.fillText(fitText(ctx, d.sub, W - padX * 2), padX, 0.1 * PX); }
      } else if (d.kind === 'button') {
        const look = d.variant === 'solid' ? { fill: d.fill, edge: d.fill, ink: d.ink || '#ffffff', hFill: d.hover || d.fill, hEdge: d.hover || d.fill, hInk: d.ink || '#ffffff' } : (BTN[d.variant] || BTN.default);
        const hv = this.hovered;
        rrect(ctx, 3, 3, W - 6, H - 6, Math.min(0.018, h * 0.32) * PX);
        ctx.fillStyle = hv ? look.hFill : look.fill; ctx.fill();
        ctx.lineWidth = hv && d.variant !== 'solid' ? 5 : 3; ctx.strokeStyle = hv ? look.hEdge : look.edge; ctx.stroke();
        if (d.label) {
          ctx.fillStyle = hv ? look.hInk : look.ink;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          const lines = String(d.label).split('\n');
          let size = d.size;
          ctx.font = font(size, d.weight);
          const maxW = W - 0.02 * PX;
          const widest = () => Math.max(...lines.map((l) => ctx.measureText(l).width));
          while (widest() > maxW && size > d.size * 0.6) { size *= 0.94; ctx.font = font(size, d.weight); }
          const lh = size * 1.22 * PX, y0 = H / 2 - (lines.length - 1) * lh / 2;
          lines.forEach((l, i) => ctx.fillText(fitText(ctx, l, maxW), W / 2, y0 + i * lh));
        }
      } else if (d.kind === 'slider') {
        // a rail, the filled part up to the value, and a round knob, all in one picture so it is
        // drawn exactly like the buttons
        const m = 0.03 * PX, rw = W - m * 2, rh = 0.014 * PX, x = m + Math.max(0, Math.min(1, d.value)) * rw;
        const accent = this.hovered || this.held ? '#1f4f92' : '#2f6fc4';
        ctx.fillStyle = 'rgba(255,255,255,0.01)'; ctx.fillRect(0, 0, W, H); // whole bar is pointable
        rrect(ctx, m, H / 2 - rh / 2, rw, rh, rh / 2); ctx.fillStyle = '#d5d9e0'; ctx.fill();
        if (x - m > 1) { rrect(ctx, m, H / 2 - rh / 2, x - m, rh, rh / 2); ctx.fillStyle = accent; ctx.fill(); }
        ctx.beginPath(); ctx.arc(x, H / 2, 0.024 * PX, 0, Math.PI * 2); ctx.fillStyle = accent; ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#ffffff'; ctx.stroke();
      } else {
        if (d.bg) { rrect(ctx, 0, 0, W, H, 0.016 * PX); ctx.fillStyle = d.bg; ctx.fill(); }
        ctx.font = font(d.size, d.weight);
        ctx.fillStyle = d.color || UI.ink; ctx.textBaseline = 'middle';
        ctx.textAlign = d.align === 'center' ? 'center' : d.align === 'right' ? 'right' : 'left';
        const x = d.align === 'center' ? W / 2 : d.align === 'right' ? W - this.pad * PX : this.pad * PX;
        const lh = d.size * 1.32 * PX;
        this.lines.forEach((l, i) => ctx.fillText(l, x, this.pad * PX + lh * (i + 0.5)));
      }
      this.tex.needsUpdate = true;
      this.mesh.scale.set(w, h, 1);
      // anchor: where the entity's position sits on the shape (A-Frame text style)
      this.mesh.position.x = d.anchor === 'left' ? w / 2 : d.anchor === 'right' ? -w / 2 : 0;
      this.height = h;
    }
  });
  function fitText(ctx, s, maxW) {
    s = String(s);
    if (ctx.measureText(s).width <= maxW) return s;
    while (s.length > 1 && ctx.measureText(s + '...').width > maxW) s = s.slice(0, -1);
    return s + '...';
  }
  // A label in a VR panel. anchor 'left' puts its left edge at x.
  function vrText(parent, value, x, y, o) {
    o = o || {};
    const t = el('a-entity', { position: `${x} ${y} 0.004` }, parent);
    t.setAttribute('vui', { kind: 'text', label: value, w: o.w || 0.6, size: o.size || 0.024, weight: o.weight || 500, color: o.color || UI.ink,
      align: o.align || 'left', anchor: o.anchor || 'left', bg: o.bg || '', top: !!o.top });
    return t;
  }
  const setVrText = (t, value) => t && t.setAttribute('vui', 'label', value);
  const setBtnLabel = (b, value) => b && b.setAttribute('vui', 'label', value);

  function vrButton(parent, label, x, y, w, h, onClick, opts) {
    opts = opts || {};
    const c = String(opts.color || '').toLowerCase();
    const variant = opts.variant || (c === '#2f6fc4' ? 'primary' : c === '#5b3439' || c === '#b4373f' ? 'danger' : c === '#30353e' ? 'disabled'
      : !c || c === '#363c47' || c === '#2b3e5c' ? 'default' : 'solid');
    const b = el('a-entity', { class: 'clickable', position: `${x} ${y} 0.004` }, parent);
    b.setAttribute('vui', { kind: 'button', w, h, label, variant, fill: variant === 'solid' ? opts.color : '', hover: variant === 'solid' ? (opts.hover || opts.color) : '',
      ink: opts.textColor && variant === 'solid' ? opts.textColor : '', size: Math.min((opts.charSize || 0.028) * 1.05, h * 0.5), weight: 600 });
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!fromDrag(e)) onClick(b); });
    return b;
  }

  // New 3D buttons must be added to the pointers' target lists before they can be hit.
  function refreshPointersSoon() {
    setTimeout(refreshRaycasters, 30);
    setTimeout(refreshRaycasters, 250);
  }

  function openVrKeyboard(opts) {
    closeVrKeyboard(true); closeVrPanel();
    const current = opts.mode === 'edit' ? notes.get(opts.id).data : null;
    let text = current ? current.text : '';
    let color = current ? current.color : lastNoteColor;
    let shift = !text;

    const root = el('a-entity', { class: 'vr-keyboard' }, $('#vrLayer'));
    vrKb = root;
    inFrontOfViewer(root, 1.0, -0.2);
    const bg = el('a-entity', { position: '0 0.065 -0.002' }, root);
    bg.setAttribute('vui', { kind: 'panel', w: 1.04, h: 0.95, label: current ? 'Edit sticky note' : 'New sticky note' });
    const preview = el('a-entity', { position: '0 0.375 0.001' }, root);
    preview.setAttribute('geometry', { primitive: 'plane', width: 0.98, height: 0.13 });
    preview.setAttribute('material', { color, shader: 'flat' });
    if (window.VSNLook) VSNLook.untoned(preview);
    const previewText = vrText(preview, '', -0.47, 0, { w: 0.94, size: 0.026, color: '#1d1d1f' });
    const showText = () => {
      setVrText(previewText, wrapLines(text + '_', 52).slice(-3).join('\n'));
      preview.setAttribute('material', 'color', color);
      if (ghost) ghost.setAttribute('material', 'color', color);
    };
    const add = (s) => { if (text.length + s.length <= config.maxText) text += s; showText(); };

    // quick phrases (fastest way to comment, especially in Cardboard)
    ['Looks good', 'Question:', 'Clash here', 'Needs change'].forEach((ph, i) => vrButton(root, ph, -0.3675 + i * 0.245, 0.255, 0.235, 0.07, () => {
      add((text && !/\s$/.test(text) ? ' ' : '') + ph); shift = false; refreshKeys();
    }, { color: '#2b3e5c', hover: '#2f6fc4', charSize: 0.02 }));

    // letter keys: 8.5 cm squares
    const KEY = 0.085, PITCH = 0.095;
    const rows = ['1234567890', 'qwertyuiop', "asdfghjkl'", 'zxcvbnm,.?'];
    const letterKeys = [];
    rows.forEach((row, r) => {
      [...row].forEach((ch, c) => {
        const k = vrButton(root, ch, -0.4275 + c * PITCH, 0.15 - r * PITCH, KEY, KEY, () => {
          add(shift ? ch.toUpperCase() : ch);
          if (shift) { shift = false; refreshKeys(); }
        }, { charSize: 0.04 });
        if (/[a-z]/.test(ch)) letterKeys.push({ k, ch });
      });
    });
    const refreshKeys = () => letterKeys.forEach(({ k, ch }) => setBtnLabel(k, shift ? ch.toUpperCase() : ch));

    const by = 0.15 - 4 * PITCH;
    vrButton(root, 'Shift', -0.38, by, 0.18, KEY, () => { shift = !shift; refreshKeys(); }, { charSize: 0.03 });
    vrButton(root, 'space', -0.055, by, 0.45, KEY, () => add(' '), { charSize: 0.03 });
    vrButton(root, '!', 0.2225, by, KEY, KEY, () => add('!'), { charSize: 0.04 });
    vrButton(root, 'Delete', 0.3725, by, 0.195, KEY, () => { text = text.slice(0, -1); showText(); }, { color: '#5b3439', hover: '#b4373f', charSize: 0.028 });

    const cy = by - 0.105;
    config.noteColors.forEach((c, i) => vrButton(root, '', -0.44 + i * 0.07, cy, 0.06, 0.06, () => { color = c; showText(); }, { color: c, hover: c }));
    vrButton(root, 'Cancel', 0.08, cy, 0.17, 0.075, () => closeVrKeyboard(), { charSize: 0.028 });
    vrButton(root, 'Post', 0.33, cy, 0.24, 0.075, () => { closeVrKeyboard(true); submitNote(opts, text, color); }, { color: '#2f6fc4', hover: '#4d8fe0', textColor: '#ffffff', charSize: 0.034 });

    refreshKeys();
    showText();
    refreshPointersSoon();
  }
  function closeVrKeyboard(keepGhost) {
    if (vrKb && vrKb.parentNode) vrKb.parentNode.removeChild(vrKb);
    vrKb = null;
    if (!keepGhost) hideGhost();
  }

  function openVrPanel(n) {
    closeVrPanel(); closeVrKeyboard();
    openNoteId = n.id;
    const root = el('a-entity', { class: 'vr-panel' }, $('#vrLayer'));
    vrPanel = root;
    inFrontOfViewer(root, 1.0, -0.1);
    const W = 0.8;
    const LH = 0.042;
    const lines = wrapLines(font3d(n.text), 30).slice(0, 10);
    const paperH = lines.length * LH + 0.06;
    const total = paperH + 0.22;
    const bg = el('a-entity', { position: '0 0 -0.002' }, root);
    bg.setAttribute('vui', { kind: 'panel', w: W + 0.06, h: total });
    const top = total / 2;
    const paper = el('a-entity', { position: `0 ${top - 0.03 - paperH / 2} 0.001` }, root);
    paper.setAttribute('geometry', { primitive: 'plane', width: W, height: paperH });
    paper.setAttribute('material', { color: n.color, shader: 'flat' });
    if (window.VSNLook) VSNLook.untoned(paper);
    vrText(paper, n.text, -W / 2 + 0.03, 0, { w: W - 0.06, size: 0.03, color: '#1d1d1f' });
    vrText(root, `${n.author}, ${ago(n.ts)}`, -W / 2, top - 0.03 - paperH - 0.04, { w: 0.6, size: 0.022, color: UI.steel });
    const y = -top + 0.06;
    const btns = [[`${n.voted ? 'Voted' : '+1'}${n.votes ? ` (${n.votes})` : ''}`, () => send({ type: 'note-vote', id: n.id })]];
    if (n.mine) btns.push(['Edit', () => { closeVrPanel(); compose({ mode: 'edit', id: n.id }); }]);
    if (n.mine || me.isAdmin) btns.push(['Delete', () => { closeVrPanel(); send({ type: 'note-delete', id: n.id }); }]);
    btns.push(['Close', () => closeVrPanel()]);
    const gap = 0.015;
    const w = (W - gap * (btns.length - 1)) / btns.length;
    btns.forEach(([label, fn], i) => vrButton(root, label, -W / 2 + w / 2 + i * (w + gap), y, w, 0.08, fn, { charSize: 0.03 }));
    refreshPointersSoon();
  }
  // Object menu in VR: same choices as on screen (replacing a file needs a phone or computer)
  function vrPanelBase(width, height, title, subtitle, low) {
    closeVrPanel(); closeVrKeyboard(true);
    const root = el('a-entity', { class: 'vr-panel' }, $('#vrLayer'));
    vrPanel = root;
    if (low) { // off to the right, angled toward you, so the object stays in view
      const cam = scene.camera;
      const pos = cam.getWorldPosition(new THREE.Vector3());
      const dir = cam.getWorldDirection(new THREE.Vector3()); dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
      dir.normalize();
      const right = new THREE.Vector3(-dir.z, 0, dir.x);
      const p = pos.clone().addScaledVector(dir, 0.72).addScaledVector(right, 0.5);
      p.y = pos.y - 0.3;
      root.object3D.position.copy(p);
      root.object3D.lookAt(pos.x, p.y, pos.z);
      root.object3D.rotateX(-0.35);
    }
    else inFrontOfViewer(root, 1.0, -0.18);
    const bg = el('a-entity', { position: '0 0 -0.002' }, root);
    bg.setAttribute('vui', { kind: 'panel', w: width, h: height, label: title || '', sub: subtitle || '' });
    return root;
  }
  function openVrItemMenu(id) {
    const rec = items.get(id);
    if (!rec) return;
    const d = rec.data, manage = canManage(d);
    const rows = [
      ['Add sticky note here', () => { const p = menuPlace; closeItemMenu(true); if (p) startNoteAt(p, id); }, { color: '#2f6fc4', hover: '#4d8fe0' }],
      ['Move, rotate or resize', () => { closeItemMenu(); openAdjust(id); }]
    ];
    if (d.kind === 'model') rows.push([d.cut ? 'Section cut (on)' : 'Section cut', () => { closeItemMenu(); openSection(id); }]);
    if (d.rx || d.rz) rows.push(['Stand upright', () => { closeItemMenu(); adjustPatch(id, { rx: 0, rz: 0 }, true); }]);
    if (d.booth) rows.push(['Reset position', () => { closeItemMenu(); resetToSlot(id); toast('Back in its booth spot.'); }]);
    rows.push([manage ? (d.kind === 'pdf' ? 'Remove PDF' : 'Remove model') : 'Remove (uploader only)',
      (() => {
        // two presses, since there is no confirmation box in VR
        let armed = false;
        return (b) => {
          if (!manage) return vrToast('Only the person who made it, the room creator or the admin can remove it.', 5000);
          if (!armed) {
            armed = true;
            setBtnLabel(b, 'Press again to remove');
            setTimeout(() => { armed = false; if (b.parentNode) setBtnLabel(b, d.kind === 'pdf' ? 'Remove PDF' : 'Remove model'); }, 4000);
            return;
          }
          closeItemMenu(); send({ type: 'item-delete', id });
        };
      })(),
      manage ? { color: '#5b3439', hover: '#b4373f' } : { color: '#30353e', hover: '#30353e' }]);
    rows.push(['Close', () => closeItemMenu()]);
    const pdf = d.kind === 'pdf';
    const anim = d.kind === 'model' && rec.anim;
    const W = 0.62, STEP = 0.09, HEAD = 0.2 + (pdf || anim ? STEP : 0);
    const H = HEAD + rows.length * STEP + 0.03;
    // off to the side and low, so it never covers the object or its page arrows
    const root = vrPanelBase(W, H, itemTitle(d), d.kind === 'model' ? 'Tip: point at it and squeeze the grip to grab it' : describeItem(d), true);
    vrPageText = null;
    if (pdf) {
      const y = H / 2 - 0.2 - STEP / 2 + 0.02;
      vrButton(root, '< Prev', -W / 2 + 0.11, y, 0.18, 0.075, () => turnPage(id, -1), { charSize: 0.026 });
      vrPageText = vrText(root, '', 0, y, { w: 0.24, size: 0.022, align: 'center', anchor: 'center', weight: 600 });
      vrButton(root, 'Next >', W / 2 - 0.11, y, 0.18, 0.075, () => turnPage(id, 1), { charSize: 0.026 });
      syncMenuPages(rec);
    }
    if (anim) {
      const L = animLabel(rec);
      const y = H / 2 - 0.2 - STEP / 2 + 0.02;
      const many = rec.anim.clips.length > 1;
      const bw = many ? 0.17 : 0.26;
      const xs = many ? [-0.19, 0, 0.19] : [-0.14, 0.14];
      vrButton(root, L.play, xs[0], y, bw, 0.075, () => sendAnim(id, { p: L.play !== 'Pause' }), { charSize: 0.026, color: '#2f6fc4', hover: '#4d8fe0' });
      vrButton(root, L.loop ? 'Loop: on' : 'Loop: off', xs[1], y, bw, 0.075, () => sendAnim(id, { l: !L.loop }), { charSize: 0.024 });
      if (many) vrButton(root, 'Next anim', xs[2], y, bw, 0.075, () => sendAnim(id, { i: (L.i + 1) % rec.anim.clips.length, p: true }), { charSize: 0.024 });
    }
    rows.forEach(([label, fn, opts], i) => vrButton(root, label, 0, H / 2 - HEAD - STEP / 2 - i * STEP + 0.02, W - 0.08, 0.075, fn, Object.assign({ charSize: 0.028 }, opts || {})));
    refreshPointersSoon();
  }
  let vrPageText = null;
  // In a headset the form opens in a browser tab, which ends VR.
  function openVrBoothForm(n) {
    const l = boothLinks.get(n);
    if (!l) return vrToast('Add form links from a phone or computer (press the sign there).', 3200);
    const W = 0.62;
    const root = vrPanelBase(W, 0.42, `Booth ${n}: ${l.label}`, 'Opens in a browser tab and leaves VR');
    const go = () => {
      const opened = openFormTab(n);
      closeVrPanel();
      if (scene.is('vr-mode')) try { scene.exitVR(); } catch (e) { /* already leaving */ }
      if (!opened) setTimeout(() => { boothFormN = n; showBoothForm(n); openSheet('#boothForm'); }, 400);
    };
    vrButton(root, 'Open form', 0, 0.02, W - 0.08, 0.085, go, { color: '#1f7a5a', hover: '#2aa077', charSize: 0.032 });
    vrButton(root, 'Stay in VR', 0, -0.1, W - 0.08, 0.075, () => closeVrPanel(), { charSize: 0.028 });
    refreshPointersSoon();
  }
  let vrSectionText = null;
  function openVrSection(id) {
    const rec = items.get(id);
    if (!rec) return;
    const W = 0.78;
    const root = vrPanelBase(W, 0.62, `Section cut: ${itemTitle(rec.data)}`, 'Hold the trigger on the bar and slide to move the cut', true);
    const b = (label, x, y, w, act, opts) => vrButton(root, label, x, y, w, 0.07, () => sectionAction(act), Object.assign({ charSize: 0.024 }, opts || {}));
    b('Off', -0.29, 0.13, 0.14, 'off');
    b('Horizontal', -0.12, 0.13, 0.18, 'a-y');
    b('Side to side', 0.07, 0.13, 0.18, 'a-x');
    b('Front to back', 0.26, 0.13, 0.18, 'a-z');
    vrSectionText = vrText(root, '', -W / 2 + 0.04, 0.05, { w: 0.7, size: 0.022 });
    const c0 = rec.data.cut;
    vrCutSlider = vrSlider(root, { x: 0, y: -0.04, w: W - 0.12, min: 0, max: 1, step: 0.001, value: c0 ? c0.t : 0.5,
      onInput: (v) => { const c = rec.data.cut; if (c) sendCut(id, { ...c, t: +v.toFixed(4) }); },
      onCommit: () => { flushAdjust(); syncSectionUI(); } });
    b('-', -0.22, -0.125, 0.1, 'c-');
    b('+', -0.1, -0.125, 0.1, 'c+');
    b('Flip the side removed', 0.17, -0.125, 0.34, 'flip');
    vrButton(root, 'Done', 0, -0.225, 0.3, 0.07, () => closeSection(), { color: '#2f6fc4', hover: '#4d8fe0', charSize: 0.03 });
    syncSectionUI();
    refreshPointersSoon();
  }
  // A slider for VR: point the laser at the bar and hold the trigger, then move the laser left or
  // right. It follows the laser even if it slips off the bar, until the trigger is let go.
  let vrDrag = null;
  function vrSlider(parent, o) {
    const g = el('a-entity', { position: `${o.x} ${o.y} 0.004` }, parent);
    const w = o.w, H = 0.06;
    const track = el('a-entity', { class: 'clickable vr-slider' }, g);
    track.setAttribute('vui', { kind: 'slider', w: w + 0.06, h: H, value: 0 });
    const api = { value: o.value, dragging: false, track };
    const look = (held) => { const c = track.components.vui; if (c) { c.held = held; c.draw(); } };
    api.set = (v) => {
      api.value = clamp(v, o.min, o.max);
      track.setAttribute('vui', 'value', (api.value - o.min) / (o.max - o.min));
    };
    api.set(o.value);
    const plane = new THREE.Plane(), hit = new THREE.Vector3(), local = new THREE.Vector3();
    const fromRay = (cursorEl) => {
      const rc = cursorEl && cursorEl.components && cursorEl.components.raycaster;
      if (!rc) return;
      g.object3D.updateMatrixWorld(true);
      const n = new THREE.Vector3(0, 0, 1).transformDirection(g.object3D.matrixWorld);
      plane.setFromNormalAndCoplanarPoint(n, g.object3D.getWorldPosition(new THREE.Vector3()));
      if (!rc.raycaster.ray.intersectPlane(plane, hit)) return;
      local.copy(hit); g.object3D.worldToLocal(local);
      let v = o.min + clamp((local.x + w / 2) / w, 0, 1) * (o.max - o.min);
      if (o.step) v = Math.round(v / o.step) * o.step;
      if (v !== api.value) { api.set(v); o.onInput(api.value); }
    };
    api.fromRay = fromRay;
    track.addEventListener('mousedown', (e) => {
      const cursorEl = e.detail && e.detail.cursorEl;
      if (!cursorEl || !cursorEl.components || !cursorEl.components.raycaster) return;
      e.stopPropagation();
      stopVrDrag();
      api.dragging = true; look(true);
      const end = () => stopVrDrag();
      vrDrag = { api, cursorEl, end, timer: setInterval(() => fromRay(cursorEl), 33),
        done: () => { api.dragging = false; look(false); if (o.onCommit) o.onCommit(api.value); } };
      ['triggerup', 'mouseup', 'selectend'].forEach((ev) => cursorEl.addEventListener(ev, end, { once: true }));
      fromRay(cursorEl);
    });
    return api;
  }
  function stopVrDrag() {
    if (!vrDrag) return;
    const d = vrDrag; vrDrag = null;
    clearInterval(d.timer);
    ['triggerup', 'mouseup', 'selectend'].forEach((ev) => d.cursorEl.removeEventListener(ev, d.end));
    d.done();
  }
  let vrAdjust = null; // the sliders of the open VR adjust panel
  function openVrAdjust(id) {
    const rec = items.get(id);
    if (!rec) return;
    const d = rec.data, model = d.kind === 'model';
    const W = 0.8, H = 0.74;
    const root = vrPanelBase(W, H, `Adjust ${itemTitle(d)}`, 'Hold the trigger on a bar and slide', true);
    const text = (value, x, y, opts) => vrText(root, value, x, y, Object.assign({ w: 0.5, size: 0.024, color: UI.steel, weight: 600 }, opts || {}));
    const b = (label, x, y, w, act) => vrButton(root, label, x, y, w, 0.065, () => adjustAction(act), { charSize: 0.024 });
    const SW = W - 0.12;
    const r = SCALE_RANGE[d.kind] || SCALE_RANGE.model;
    // size (the slider moves on a log scale, like the one on screens)
    text('Size', -W / 2 + 0.04, 0.22);
    const vrScale = (r2) => scaleText(r2);
    const sizeVal = text(vrScale(rec), -W / 2 + 0.15, 0.22, { color: UI.ink, w: 0.6, weight: 500 });
    const size = vrSlider(root, { x: 0, y: 0.16, w: SW, min: r[0], max: r[1], step: 0.005, value: Math.log10(d.s || 1),
      onInput: (v) => adjustPatch(id, { s: +(10 ** v).toPrecision(5) }), onCommit: () => flushAdjust() });
    if (model) { b('Real size 1:1', -0.14, 0.09, 0.24, 's1'); b('Fit the booth', 0.14, 0.09, 0.24, 'sfit'); }
    // rotation
    text('Turn', -W / 2 + 0.04, 0.01);
    const rotVal = text(`${Math.round(d.ry || 0) % 360}°`, -W / 2 + 0.15, 0.01, { color: UI.ink, w: 0.6, weight: 500 });
    const rot = vrSlider(root, { x: 0, y: -0.05, w: SW, min: 0, max: 359, step: 1, value: Math.round(d.ry || 0) % 360,
      onInput: (v) => adjustPatch(id, { ry: v }), onCommit: () => flushAdjust() });
    // position: small steps, relative to where you look
    text('Move', -W / 2 + 0.04, -0.13);
    b('Left', -0.2, -0.13, 0.1, 'm-l'); b('Right', -0.09, -0.13, 0.1, 'm-r'); b('Away', 0.02, -0.13, 0.1, 'm-f'); b('Closer', 0.13, -0.13, 0.1, 'm-b');
    b('Up', 0.27, -0.13, 0.09, 'm-u'); b('Down', 0.27, -0.205, 0.09, 'm-d');
    if (d.booth) b('Reset position', -0.09, -0.205, 0.32, 'reset');
    vrButton(root, 'Done', 0, -0.3, 0.3, 0.07, () => { stopVrDrag(); closeAdjust(); }, { color: '#2f6fc4', hover: '#4d8fe0', charSize: 0.03 });
    vrAdjust = { id, size, rot, sizeVal, rotVal, vrScale };
    refreshPointersSoon();
  }
  // keep the VR sliders in step with changes (yours, the buttons, or someone else's)
  function syncVrAdjust() {
    const a = vrAdjust, rec = a && items.get(a.id);
    if (!rec || !vrPanel) return;
    const d = rec.data;
    if (!a.size.dragging) a.size.set(Math.log10(d.s || 1));
    if (!a.rot.dragging) a.rot.set(Math.round(d.ry || 0) % 360);
    setVrText(a.sizeVal, a.vrScale(rec));
    setVrText(a.rotVal, `${Math.round(d.ry || 0) % 360}°`);
  }

  // ---------------- grabbing in VR ----------------
  // Point the laser at a model or a site object and squeeze the grip to hold it. One hand: it
  // follows the controller and turns every way the controller turns, and that hand's thumbstick
  // pushes it away or pulls it closer (up / down) and spins it around its own vertical (left /
  // right). Squeeze the other grip on the same thing to use both hands: pull them apart or together
  // to scale it, and turn the line between your hands to rotate it. "Stand upright" (in its menu)
  // and "Reset position" take the tilt away again.
  // Walking with a hand's thumbstick pauses while that hand holds something.
  window.VSN_GRAB = { left: false, right: false };
  const grabHands = { left: $('#leftHand'), right: $('#rightHand') };
  const grabStick = { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } };
  let grabbing = null; // { kind: 'item' | 'prop', id, hands: [side...], snap }
  let placing = null; // placing site objects: { t, moveId, ghost, last } (see below)
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const handPos = (side) => grabHands[side].object3D.getWorldPosition(new THREE.Vector3());
  const handQuat = (side) => grabHands[side].object3D.getWorldQuaternion(new THREE.Quaternion());
  function pulse(side, strength, ms) {
    try {
      const tc = grabHands[side].components['tracked-controls'];
      const gp = tc && tc.controller && tc.controller.gamepad;
      const act = gp && gp.hapticActuators && gp.hapticActuators[0];
      if (act && act.pulse) act.pulse(strength, ms);
    } catch (e) { /* no haptics */ }
  }
  // What a hit belongs to: a site object first (they sit on models), then a model.
  function ownerOfHit(obj) {
    for (const pr of props.values()) if (isInside(obj, pr.el.object3D)) return { kind: 'prop', id: pr.data.id };
    for (const rec of items.values()) if (rec.data.kind === 'model' && rec.content && isInside(obj, rec.content.object3D)) return { kind: 'item', id: rec.data.id };
    return null;
  }
  // The thing this hand's laser points at (the first thing it hits must be it).
  // anyHit: for the second hand, it may be anywhere along the laser (past a wall edge, say).
  function grabbableUnderLaser(side, anyHit) {
    const rc = grabHands[side].components.raycaster;
    const hits = (rc && rc.intersections) || [];
    for (const hit of anyHit ? hits.slice(0, 6) : hits.slice(0, 1)) {
      const o = ownerOfHit(hit.object);
      if (o) return o;
    }
    return null;
  }
  const grabRec = (g) => (g.kind === 'prop' ? props.get(g.id) : items.get(g.id));
  const grabObj = (g, rec) => (g.kind === 'prop' ? rec.el.object3D : rec.root.object3D);
  function grabSnapshot() {
    const rec = grabRec(grabbing);
    if (!rec) return;
    const o = grabObj(grabbing, rec);
    o.updateMatrixWorld(true);
    const s = { P: o.getWorldPosition(new THREE.Vector3()), Q: o.getWorldQuaternion(new THREE.Quaternion()), sc: rec.data.s || 1, push: 1, spin: 0 };
    if (grabbing.hands.length === 1) {
      const side = grabbing.hands[0];
      s.h = handPos(side); s.hq = handQuat(side);
    } else {
      const a = handPos('left'), b = handPos('right');
      s.mid = a.clone().add(b).multiplyScalar(0.5);
      s.v = b.clone().sub(a);
      s.dist = Math.max(0.05, s.v.length());
    }
    grabbing.snap = s;
  }
  function grabStart(side) {
    if (!scene.is('vr-mode') || placing) return;
    if (grabbing) {
      if (grabbing.hands.includes(side)) return;
      const t = grabbableUnderLaser(side, true);
      if (!t || t.id !== grabbing.id) return; // the other hand must point at the same thing
      grabbing.hands.push(side);
    } else {
      const t = grabbableUnderLaser(side);
      if (!t) return;
      closeItemMenu(); closeVrPanel();
      grabbing = { kind: t.kind, id: t.id, hands: [side] };
      selectItem(t.id);
    }
    window.VSN_GRAB[side] = true;
    grabStick[side].x = grabStick[side].y = 0;
    const rm = $('#rig').components['rig-move'];
    if (rm) { const ax = side === 'left' ? rm.axisL : rm.axisR; if (ax) { ax.x = 0; ax.y = 0; } }
    pulse(side, 0.45, 35);
    grabSnapshot();
  }
  function grabEnd(side) {
    if (!grabbing || !grabbing.hands.includes(side)) return;
    window.VSN_GRAB[side] = false;
    grabbing.hands = grabbing.hands.filter((h) => h !== side);
    pulse(side, 0.25, 20);
    if (grabbing.hands.length) { grabSnapshot(); return; }
    if (grabbing.kind === 'prop') flushProp(); else flushAdjust();
    const id = grabbing.id;
    grabbing = null;
    if (adjustId !== id && menuItemId !== id) selectItem(null);
  }
  ['left', 'right'].forEach((side) => {
    const h = grabHands[side];
    h.addEventListener('gripdown', () => grabStart(side));
    h.addEventListener('gripup', () => grabEnd(side));
    h.addEventListener('thumbstickmoved', (e) => { grabStick[side].x = e.detail.x || 0; grabStick[side].y = e.detail.y || 0; });
  });
  scene.addEventListener('exit-vr', () => { if (grabbing) [...grabbing.hands].forEach(grabEnd); });
  // Put a held thing where its world position, rotation and scale say, in its parent's terms.
  const R2D = THREE.MathUtils.radToDeg;
  function grabApply(g, rec, P, Q, sc) {
    const o = grabObj(g, rec), parent = o.parent;
    parent.updateMatrixWorld(true);
    const lp = parent.worldToLocal(P.clone());
    const lq = parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(Q);
    const r3 = (v) => +v.toFixed(3);
    if (g.kind === 'prop') { propPatch(g.id, { p: lp.toArray().map((v) => +v.toFixed(4)), q: lq.toArray().map((v) => +v.toFixed(5)), s: +sc.toPrecision(5) }); return; }
    const e = new THREE.Euler().setFromQuaternion(lq, 'YXZ');
    const tilt = (v) => { const d = +R2D(v).toFixed(1); return Math.abs(d) < 0.5 ? 0 : d; };
    adjustPatch(g.id, { p: lp.toArray().map(r3), ry: +(((R2D(e.y) % 360) + 360) % 360).toFixed(1), rx: tilt(e.x), rz: tilt(e.z), s: +sc.toPrecision(5) });
  }
  let grabSent = 0;
  AFRAME.registerComponent('vsn-grab', {
    tick(t, dt) {
      if (placing) placeTick();
      if (!grabbing) return;
      const rec = grabRec(grabbing);
      if (!rec) { grabbing = null; window.VSN_GRAB.left = window.VSN_GRAB.right = false; return; }
      const s = grabbing.snap, sec = Math.min(0.1, (dt || 16) / 1000);
      const lim = grabbing.kind === 'prop' ? [0.05, 20] : [10 ** SCALE_RANGE.model[0], 10 ** SCALE_RANGE.model[1]];
      let P, Q, sc = s.sc;
      if (grabbing.hands.length === 1) {
        const side = grabbing.hands[0], st = grabStick[side];
        // thumbstick: up pushes away, down pulls closer; left / right spins it around its own up
        if (Math.abs(st.y) > 0.2) s.push = clamp(s.push * Math.exp(-st.y * 1.6 * sec), 0.05, 20);
        if (Math.abs(st.x) > 0.2) s.spin -= st.x * 1.8 * sec;
        const dq = handQuat(side).multiply(s.hq.clone().invert()); // how the hand has turned since the grab
        P = handPos(side).add(s.P.clone().sub(s.h).multiplyScalar(s.push).applyQuaternion(dq));
        Q = dq.multiply(s.Q);
        if (s.spin) Q.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, s.spin));
      } else {
        const a = handPos('left'), b = handPos('right');
        const mid = a.clone().add(b).multiplyScalar(0.5), v = b.clone().sub(a);
        sc = clamp(s.sc * Math.max(0.05, v.length()) / s.dist, lim[0], lim[1]);
        const k = sc / s.sc;
        const dq = new THREE.Quaternion().setFromUnitVectors(s.v.clone().normalize(), v.normalize());
        P = mid.add(s.P.clone().sub(s.mid).multiplyScalar(k).applyQuaternion(dq));
        Q = dq.multiply(s.Q);
      }
      // show it every frame; the patches go out at most every 90 ms
      if (t - grabSent > 30) { grabSent = t; grabApply(grabbing, rec, P, Q, sc); }
    }
  });
  scene.setAttribute('vsn-grab', '');

  // ---------------- site objects ----------------
  // Miniature tower cranes, trailers, trucks, fences and so on (props.js) that anyone can place on
  // a model to try out a site layout. Placed on a model they belong to it: they are real size in
  // the model's own space, so they take on its scale and move, turn and scale with it.
  // Quest: Y opens the list. Screens: Objects > Site objects.
  const props = new Map(); // id -> { data, el, inner }
  // props.js normally comes before this script; if a browser served an old copy of the page
  // without it, fetch it now instead of stopping the whole app.
  let propsReady = window.VSNProps ? Promise.resolve() : new Promise((resolve) => {
    reportProblem('props-missing', { message: 'props.js was not on the page; loading it' });
    const sc = document.createElement('script');
    sc.src = '/props.js?v=' + Date.now();
    sc.onload = resolve; sc.onerror = resolve;
    document.head.appendChild(sc);
  });
  const PROP_NAME = {};
  propsReady.then(() => { if (window.VSNProps) VSNProps.TYPES.forEach((x) => { PROP_NAME[x.t] = x.name; }); });
  if (window.VSNProps) VSNProps.TYPES.forEach((x) => { PROP_NAME[x.t] = x.name; });
  function propParent(d) {
    if (!d.on) return $('#items');
    const rec = items.get(d.on);
    return rec ? rec.inner : null;
  }
  function addProp(d) {
    if (!window.VSNProps) { propsReady.then(() => { if (window.VSNProps) addProp(d); }); return; }
    if (props.has(d.id)) { updateProp(d); return; }
    const parent = propParent(d);
    if (!parent) return; // its model is gone
    const e = el('a-entity', { class: 'clickable site-prop' }, parent);
    const g = VSNProps.build(d.t);
    if (!g) return;
    e.setObject3D('mesh', g);
    const rec = { data: { ...d }, el: e, inner: e };
    props.set(d.id, rec);
    applyPropTransform(rec);
    e.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (fromDrag(ev) || !joined || placing) return;
      openPropMenu(d.id);
    });
    refreshPointersSoon();
  }
  function applyPropTransform(rec) {
    const o = rec.el.object3D, d = rec.data;
    o.position.fromArray(d.p);
    o.quaternion.fromArray(d.q || [0, 0, 0, 1]);
    o.scale.setScalar(d.s || 1);
    if (window.VSNLook) VSNLook.refreshShadows();
  }
  function updateProp(patch) {
    const rec = props.get(patch.id);
    if (!rec) return;
    if (patch.on !== undefined && (patch.on || null) !== (rec.data.on || null)) { // moved onto another model
      const d = { ...rec.data, ...patch };
      removeProp(patch.id); addProp(d);
      if (selection && selection.id === patch.id) selectItem(patch.id);
      return;
    }
    Object.assign(rec.data, patch);
    applyPropTransform(rec);
    if (selection && selection.id === patch.id) refreshSelection();
  }
  function removeProp(id) {
    const rec = props.get(id);
    if (!rec) return;
    if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
    props.delete(id);
    if (propMenuId === id) closePropMenu();
    if (selection && selection.id === id) selectItem(null);
    if (window.VSNLook) VSNLook.refreshShadows();
  }
  // Changes are shown at once and sent to everyone at most every 90 ms, like moving a model.
  let propTimer = null, propPending = null;
  function propPatch(id, patch, immediate) {
    updateProp({ id, ...patch });
    if (propPending && propPending.id !== id) flushProp();
    propPending = Object.assign(propPending || { id }, patch);
    if (immediate) { clearTimeout(propTimer); propTimer = null; flushProp(); return; }
    if (!propTimer) propTimer = setTimeout(() => { propTimer = null; flushProp(); }, 90);
  }
  function flushProp() { if (propPending) { send({ type: 'prop-update', ...propPending }); propPending = null; } }

  // -- placing: a see-through copy follows the laser (or the mouse); pull the trigger (click) to
  // put one down. Stays on for the next one until Y (Quest) or Esc, so fences and cones go quickly.
  function startPlacing(t, moveId) {
    if (!window.VSNProps) return toast('Site objects are still loading. Try again in a moment.');
    stopPlacing(true);
    closeItemMenu(); closePropMenu(); closeVrPanel();
    if ($('#panel') && !$('#panel').hidden) closeSheet('#panel');
    const ghost = VSNProps.ghost(t);
    ghost.visible = false;
    scene.object3D.add(ghost);
    placing = { t, moveId: moveId || null, ghost, last: null };
    const name = PROP_NAME[t].toLowerCase();
    const vr = scene.is('vr-mode');
    toast(moveId ? (vr ? `Point where the ${name} should go and pull the trigger.` : `Click where the ${name} should go. Esc to cancel.`)
      : (vr ? `Point at a model and pull the trigger to place the ${name}. Press Y when you are done.` : `Click on a model to place the ${name}. Click again for another, Esc when you are done.`), 5000);
  }
  function stopPlacing(quiet) {
    if (!placing) return;
    scene.object3D.remove(placing.ghost);
    placing.ghost.traverse((o) => { if (o.isMesh) o.material.dispose(); });
    placing = null;
    if (!quiet) toast('Done placing site objects.');
  }
  // Where a hit would put the object: on the model it hit (in the model's own space, standing
  // upright on it and facing you), or on the floor at the scale of the nearest model.
  function placeFromHits(hits) {
    const cam = scene.camera.getWorldPosition(new THREE.Vector3());
    for (const hit of hits || []) {
      if (!hit || !hit.object || isInside(hit.object, $('#vrLayer').object3D) || isInside(hit.object, $('#avatars').object3D)) continue;
      if (placing.moveId && props.has(placing.moveId) && isInside(hit.object, props.get(placing.moveId).el.object3D)) continue;
      const own = ownerOfHit(hit.object);
      let model = null;
      if (own && own.kind === 'item') model = items.get(own.id);
      else if (own && own.kind === 'prop') { const pr = props.get(own.id); model = pr && pr.data.on ? items.get(pr.data.on) : null; }
      const moving = placing.moveId && props.get(placing.moveId);
      if (model) {
        const inner = model.inner.object3D;
        inner.updateMatrixWorld(true);
        const lp = inner.worldToLocal(hit.point.clone()), lc = inner.worldToLocal(cam.clone());
        const q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.atan2(lc.x - lp.x, lc.z - lp.z));
        const sc = moving && moving.data.on ? moving.data.s || 1 : 1;
        const m = inner.matrixWorld.clone().multiply(new THREE.Matrix4().compose(lp, q, new THREE.Vector3(sc, sc, sc)));
        return { on: model.data.id, p: lp, q, s: sc, m };
      }
      const P = hit.point.clone();
      const q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.atan2(cam.x - P.x, cam.z - P.z));
      let sc = moving && !moving.data.on ? moving.data.s || 0.02 : 0.02, best = 15;
      if (!moving || moving.data.on) for (const r of items.values()) { // the scale of the nearest model
        if (r.data.kind !== 'model') continue;
        const dd = r.root.object3D.getWorldPosition(new THREE.Vector3()).distanceTo(P);
        if (dd < best) { best = dd; sc = r.data.s || 1; }
      }
      return { on: null, p: P, q, s: sc, m: new THREE.Matrix4().compose(P, q, new THREE.Vector3(sc, sc, sc)) };
    }
    return null;
  }
  let placeHand = 'right';
  function placeRays() {
    if (scene.is('vr-mode') && !gazeMode) return [grabHands[placeHand], grabHands[placeHand === 'right' ? 'left' : 'right']];
    if (scene.is('vr-mode')) return [$('#gaze')];
    return [scene];
  }
  function placeTick() {
    let pl = null;
    for (const r of placeRays()) {
      const rc = r && r.components && r.components.raycaster;
      if (rc && rc.data.enabled !== false && rc.intersections && rc.intersections.length) { pl = placeFromHits(rc.intersections); if (pl) break; }
    }
    placing.last = pl;
    placing.ghost.visible = !!pl;
    if (pl) pl.m.decompose(placing.ghost.position, placing.ghost.quaternion, placing.ghost.scale);
  }
  ['left', 'right'].forEach((side) => grabHands[side].addEventListener('triggerdown', () => { if (placing) placeHand = side; }));
  // While placing, a click (trigger) puts the object down instead of doing what it normally does.
  scene.addEventListener('click', (e) => {
    if (!placing || !e.detail || !e.detail.cursorEl) return;
    if (isInside(e.target.object3D, $('#vrLayer').object3D)) return; // the floating panels still work
    e.stopPropagation();
    if (fromDrag(e)) return;
    const rc = e.detail.cursorEl.components && e.detail.cursorEl.components.raycaster;
    const pl = placeFromHits([e.detail.intersection].concat((rc && rc.intersections) || [])); // what was clicked, then what lies behind it
    if (!pl) return;
    const msg = { p: pl.p.toArray().map((v) => +v.toFixed(4)), q: pl.q.toArray().map((v) => +v.toFixed(5)), s: +pl.s.toPrecision(5), on: pl.on };
    if (placing.moveId) {
      const id = placing.moveId;
      stopPlacing(true);
      propPatch(id, msg, true);
      return;
    }
    send({ type: 'prop-add', t: placing.t, ...msg });
    const side = e.detail.cursorEl === grabHands.left ? 'left' : 'right';
    if (scene.is('vr-mode')) pulse(side, 0.3, 25);
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && placing) stopPlacing(); });
  scene.addEventListener('exit-vr', () => stopPlacing(true));

  // -- the list of site objects
  function openSiteKit() {
    if (!window.VSNProps) return toast('Site objects are still loading. Try again in a moment.');
    if (scene.is('vr-mode')) return openVrSiteKit();
    openPanel('site', 'Site objects', (body) => {
      el('p', { class: 'fine' }, body).textContent = 'Pick one, then click on a model to place it: it stands on the spot you click, facing you, at real size for the model\'s scale. Click again to place another, Esc when you are done. In a Quest headset, press Y to open this list.';
      const ul = el('ul', { class: 'objs' }, body);
      for (const x of VSNProps.TYPES) {
        const li = el('li', {}, ul);
        const head = el('div', { class: 'head' }, li);
        el('b', {}, head).textContent = x.name;
        el('div', { class: 'meta' }, li).textContent = x.note;
        const tools = el('div', { class: 'tools' }, li);
        const b = el('button', { type: 'button' }, tools); b.textContent = 'Place';
        b.onclick = () => startPlacing(x.t);
      }
      const n = props.size;
      if (n) el('p', { class: 'fine' }, body).textContent = `${n} site object${n === 1 ? '' : 's'} in this room. Click one to move, turn, resize or remove it.`;
    });
  }
  let siteKitOpen = false;
  function openVrSiteKit() {
    if (!window.VSNProps) return vrToast('Site objects are still loading.');
    const T = VSNProps.TYPES, W = 0.72, STEP = 0.085, rows = Math.ceil(T.length / 2);
    const H = 0.2 + rows * STEP + 0.12;
    const root = vrPanelBase(W, H, 'Site objects', 'Pick one, point at a model, pull the trigger. Y when done.', false);
    siteKitOpen = true;
    T.forEach((x, i) => {
      const col = i % 2, row = Math.floor(i / 2);
      vrButton(root, x.name, col ? W / 4 - 0.005 : -W / 4 + 0.005, H / 2 - 0.2 - row * STEP - STEP / 2 + 0.03, W / 2 - 0.05, 0.072, () => { siteKitOpen = false; startPlacing(x.t); }, { charSize: 0.024 });
    });
    vrButton(root, 'Close', 0, -H / 2 + 0.065, 0.3, 0.07, () => { siteKitOpen = false; closeVrPanel(); }, { color: '#2f6fc4', hover: '#4d8fe0', charSize: 0.028 });
    refreshPointersSoon();
  }
  // Y on the left controller: open the list, or finish placing. (The Quest's own menu button is
  // kept by the headset for its system menu and never reaches web pages.)
  grabHands.left.addEventListener('ybuttondown', () => {
    if (!scene.is('vr-mode') || !joined) return;
    if (placing) { stopPlacing(); return; }
    if (siteKitOpen && vrPanel) { siteKitOpen = false; closeVrPanel(); return; }
    closeItemMenu(); closePropMenu();
    openVrSiteKit();
  });

  // -- the menu of one placed object
  let propMenuId = null;
  const yawOnly = (q) => { const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(q), 'YXZ'); return new THREE.Quaternion().setFromEuler(new THREE.Euler(0, e.y, 0, 'YXZ')); };
  function isTilted(d) { const q = new THREE.Quaternion().fromArray(d.q || [0, 0, 0, 1]); return q.angleTo(yawOnly(d.q || [0, 0, 0, 1])) > 0.01; }
  function propAction(id, act) {
    const rec = props.get(id);
    if (!rec) return;
    const d = rec.data, q = new THREE.Quaternion().fromArray(d.q || [0, 0, 0, 1]);
    if (act === 'turn') propPatch(id, { q: q.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 4)).toArray().map((v) => +v.toFixed(5)) }, true);
    else if (act === 'upright') propPatch(id, { q: yawOnly(d.q || [0, 0, 0, 1]).toArray().map((v) => +v.toFixed(5)) }, true);
    else if (act === 'bigger' || act === 'smaller') propPatch(id, { s: +clamp((d.s || 1) * (act === 'bigger' ? 1.25 : 0.8), 0.0005, 1000).toPrecision(5) }, true);
    else if (act === 'move') startPlacing(d.t, id);
    else if (act === 'another') startPlacing(d.t);
    else if (act === 'remove') { closePropMenu(); send({ type: 'prop-delete', id }); }
  }
  function propInfo(d) {
    const m = d.on && items.get(d.on);
    const s = (m ? (m.data.s || 1) : 1) * (d.s || 1);
    const ratio = s < 1 ? `1:${+(1 / s).toPrecision(3)}` : `${+s.toPrecision(3)}x`;
    return `${m ? `On "${itemTitle(m.data)}"` : 'On the floor'} · ${Math.abs((d.s || 1) - 1) < 1e-3 && m ? 'real size for the model, ' : ''}${ratio} · placed by ${d.author || 'someone'}`;
  }
  function openPropMenu(id) {
    const rec = props.get(id);
    if (!rec) return;
    closeItemMenu(); if (adjustId) closeAdjust();
    selectItem(id);
    const d = rec.data, name = PROP_NAME[d.t];
    if (scene.is('vr-mode')) {
      const rows = [['Move it (point, then trigger)', 'move'], ['Turn 45°', 'turn'], ['Bigger', 'bigger'], ['Smaller', 'smaller']];
      if (isTilted(d)) rows.push(['Stand upright', 'upright']);
      rows.push(['Place another', 'another']);
      const W = 0.6, STEP = 0.085, H = 0.2 + (rows.length + 2) * STEP + 0.03;
      const root = vrPanelBase(W, H, name, 'Squeeze the grip on it to grab it', true);
      const y0 = H / 2 - 0.2 - STEP / 2 + 0.02;
      rows.forEach(([label, act], i) => vrButton(root, label, 0, y0 - i * STEP, W - 0.08, 0.072, () => propAction(id, act), { charSize: 0.024 }));
      let armed = false;
      vrButton(root, 'Remove', 0, y0 - rows.length * STEP, W - 0.08, 0.072, (b) => {
        if (!armed) { armed = true; setBtnLabel(b, 'Press again to remove'); setTimeout(() => { armed = false; if (b.parentNode) setBtnLabel(b, 'Remove'); }, 4000); return; }
        propAction(id, 'remove');
      }, { color: '#5b3439', hover: '#b4373f', charSize: 0.024 });
      vrButton(root, 'Close', 0, y0 - (rows.length + 1) * STEP, W - 0.08, 0.072, () => closePropMenu(), { charSize: 0.024 });
      propMenuId = id;
      refreshPointersSoon();
      return;
    }
    propMenuId = id;
    openPanel('prop', name, (body) => {
      const r = props.get(id);
      if (!r) { el('p', { class: 'empty' }, body).textContent = 'It has been removed.'; return; }
      el('p', { class: 'fine' }, body).textContent = propInfo(r.data);
      const tools = el('div', { class: 'tools' }, el('div', { class: 'objs' }, body));
      const tool = (label, act, cls) => { const b = el('button', { type: 'button', class: cls || '' }, tools); b.textContent = label; b.onclick = () => { if (act === 'remove' && !confirm(`Remove this ${name.toLowerCase()} for everyone?`)) return; propAction(id, act); if (act !== 'remove' && act !== 'move' && act !== 'another') refreshPanel('prop'); }; };
      tool('Move it', 'move'); tool('Turn 45°', 'turn'); tool('Bigger', 'bigger'); tool('Smaller', 'smaller');
      if (isTilted(r.data)) tool('Stand upright', 'upright');
      tool('Place another', 'another'); tool('Remove', 'remove', 'danger');
    });
  }
  function closePropMenu() {
    if (propMenuId === null) return;
    const id = propMenuId;
    propMenuId = null;
    if (scene.is('vr-mode')) closeVrPanel();
    else if (!$('#panel').hidden && $('#panel').dataset.kind === 'prop') closeSheet('#panel');
    if (selection && selection.id === id && !(grabbing && grabbing.id === id)) selectItem(null);
  }

  function closeVrPanel() {
    if (vrPanel && vrPanel.parentNode) vrPanel.parentNode.removeChild(vrPanel);
    vrPanel = null;
    siteKitOpen = false;
    if (scene.is('vr-mode')) propMenuId = null;
    vrPageText = null;
  }

  // ---------------- VR mode switching ----------------
  function setHandRays(on) { ['#leftHand', '#rightHand'].forEach((s) => $(s).setAttribute('raycaster', 'enabled', on)); }
  ['#leftHand', '#rightHand'].forEach((s) => {
    const hand = $(s);
    hand.addEventListener('controllerconnected', () => { if (scene.is('vr-mode')) hand.setAttribute('raycaster', 'enabled', true); });
    ['abuttondown', 'xbuttondown'].forEach((ev) => hand.addEventListener(ev, () => setMuted(!me.muted)));
  });
  // ---------------- fly mode ----------------
  let flying = false;
  const mover = () => $('#rig').components['rig-move'];
  function setFly(on) {
    flying = on;
    $('#rig').setAttribute('rig-move', 'fly', on);
    $('#flyBtn').setAttribute('aria-pressed', String(on));
    $('#flyPad').hidden = !on;
    $('#movePad').hidden = on || !document.body.classList.contains('has-joystick');
    if (!on && mover()) mover().setVertical(0);
    let msg;
    if (!on) msg = 'Landing. Fly mode off.';
    else if (scene.is('vr-mode') && gazeMode) msg = 'Flying: aim up or ahead and press the button to fly there. Aim at the floor to land.';
    else if (scene.is('vr-mode') || DEVICE === 'headset') msg = 'Flying: left stick moves where you look, right stick up/down rises and sinks. B to land.';
    else if (TOUCH_UI) msg = 'Flying: the left stick moves you where you look. Hold the arrows to rise or sink. Turn Fly off to land.';
    else msg = 'Flying: WASD moves where you look, Space rises, Shift sinks, click the floor to land. F toggles flying.';
    toast(msg, on ? 5000 : 1800);
  }
  $('#flyBtn').addEventListener('click', (e) => { setFly(!flying); e.currentTarget.blur(); });
  [['#flyUp', 1], ['#flyDown', -1]].forEach(([sel, dir]) => {
    const b = $(sel);
    const start = (e) => { e.preventDefault(); b.classList.add('held'); if (mover()) mover().setVertical(dir); };
    const stop = () => { b.classList.remove('held'); if (mover()) mover().setVertical(0); };
    b.addEventListener('pointerdown', start);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => b.addEventListener(t, stop));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyF' && joined && !e.repeat && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) setFly(!flying);
  });
  $('#rightHand').addEventListener('bbuttondown', () => setFly(!flying)); // Y (left) opens the site objects

  // ---------------- dual sticks (phones and tablets, outside VR) ----------------
  // Left stick moves, right stick looks around; turning the phone (gyroscope) also looks around.
  // Tap-to-walk is off on these devices, so taps only ever select boards, notes, models and PDFs.
  const TOUCH_UI = DEVICE === 'phone' || (DEVICE !== 'headset' && window.matchMedia && matchMedia('(pointer: coarse)').matches);
  function makeStick(elStick, onMove) {
    const knob = elStick.querySelector('.joy-knob');
    const R = 40; // how far the knob can travel, in px
    let pid = null, cx = 0, cy = 0;
    const move = (e) => {
      let dx = e.clientX - cx, dy = e.clientY - cy;
      const len = Math.hypot(dx, dy);
      if (len > R) { dx *= R / len; dy *= R / len; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      onMove(dx / R, dy / R);
    };
    const release = () => { pid = null; knob.style.transform = ''; elStick.classList.remove('active'); onMove(0, 0); };
    elStick.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pid = e.pointerId;
      try { elStick.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
      const r = elStick.getBoundingClientRect();
      cx = r.left + r.width / 2; cy = r.top + r.height / 2;
      elStick.classList.add('active');
      move(e);
    });
    elStick.addEventListener('pointermove', (e) => { if (e.pointerId === pid) move(e); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => elStick.addEventListener(t, (e) => { if (e.pointerId === pid) release(); }));
    elStick.addEventListener('contextmenu', (e) => e.preventDefault());
    return { release };
  }
  const moveStick = makeStick($('#joystick'), (x, y) => { if (mover()) mover().setJoystick(x, y); });
  const lookStick = makeStick($('#lookStick'), (x, y) => { if (mover()) mover().setLook(x, y); });
  function showJoystick(on) {
    $('#joystick').hidden = !on;
    $('#lookStick').hidden = !on;
    $('#movePad').hidden = !on || flying;
    document.body.classList.toggle('has-joystick', on);
    if (!on) { moveStick.release(); lookStick.release(); }
  }
  // Run (toggle) and Jump buttons beside the look stick
  $('#jumpBtn').addEventListener('pointerdown', (e) => { e.preventDefault(); if (mover()) mover().jump(); });
  $('#runBtn').addEventListener('click', (e) => { e.preventDefault(); if (mover()) mover().setSprint(!mover().sprintLock); e.currentTarget.blur(); });
  ['#jumpBtn', '#runBtn'].forEach((sel) => $(sel).addEventListener('contextmenu', (e) => e.preventDefault()));
  $('#rig').addEventListener('sprint-changed', (e) => {
    $('#runBtn').setAttribute('aria-pressed', String(e.detail.on));
    if (scene.is('vr-mode')) vrToast(e.detail.on ? 'Sprinting' : 'Walking', 1200);
  });

  // Gyroscope: on by default; iPhones need permission, asked when you press Join.
  let gyroOn = store.get('vsn.gyro') !== 'off';
  async function requestGyroPermission() {
    const DOE = window.DeviceOrientationEvent;
    if (!DOE || typeof DOE.requestPermission !== 'function') return true; // Android and others
    try {
      const r = await DOE.requestPermission();
      if (r === 'granted') { scene.emit('deviceorientationpermissiongranted'); return true; }
    } catch (e) { /* the user said no, or it was not a tap */ }
    return false;
  }
  function setGyro(on) {
    gyroOn = on;
    store.set('vsn.gyro', on ? 'on' : 'off');
    $('#cam').setAttribute('look-controls', 'magicWindowTrackingEnabled', on);
    $('#gyroBtn').setAttribute('aria-pressed', String(on));
    $('#gyroBtn').setAttribute('aria-label', on ? 'Turn off looking by turning your phone' : 'Look around by turning your phone');
  }
  function setupTouchControls() {
    if (!TOUCH_UI) return;
    $('#cam').setAttribute('look-controls', 'touchEnabled', false); // looking is the right stick and the gyroscope
    $('#gyroBtn').hidden = false;
    setGyro(gyroOn);
    showJoystick(true);
  }
  $('#gyroBtn').addEventListener('click', async () => {
    if (!gyroOn) await requestGyroPermission();
    setGyro(!gyroOn);
    toast(gyroOn ? 'Gyroscope on: turn your phone to look around.' : 'Gyroscope off: use the right stick to look around.');
  });

  // Flying on a phone or computer: tap or click empty sky to fly toward it.
  const skyRay = new THREE.Raycaster();
  function onSkyTap(e) {
    if (!flying || !joined || dragged || scene.is('vr-mode') || TOUCH_UI) return;
    const cur = scene.components.cursor;
    if (cur && cur.intersectedEl) return; // a surface, note or button handles its own tap
    const rect = scene.canvas.getBoundingClientRect();
    skyRay.setFromCamera({ x: ((e.clientX - rect.left) / rect.width) * 2 - 1, y: -((e.clientY - rect.top) / rect.height) * 2 + 1 }, scene.camera);
    mover().flyToward(skyRay.ray.direction, 4);
  }
  if (scene.canvas) scene.canvas.addEventListener('click', onSkyTap);
  else scene.addEventListener('loaded', () => scene.canvas.addEventListener('click', onSkyTap), { once: true });

  // Cardboard: the ring in the middle of your view is the pointer. Pressing the Cardboard
  // button (which taps the screen) selects whatever it points at: the floor to walk there,
  // a surface to leave a note, a note, or a button.
  let gazeMode = false;
  let lastGazeSelect = 0;
  function gazeSelect() {
    if (!gazeMode) return;
    const now = Date.now();
    if (now - lastGazeSelect < 300) return; // one press can arrive as both an XR and a touch event
    lastGazeSelect = now;
    const gaze = $('#gaze');
    gaze.emit('gazeselect', null, false);
    const rc = gaze.components.raycaster;
    if (!rc) return;
    rc.checkIntersections && rc.checkIntersections();
    const target = rc.intersectedEls[0];
    if (!target) {
      // aiming at empty sky while flying: fly that way
      if (flying) mover().flyToward(scene.camera.getWorldDirection(new THREE.Vector3()), 4);
      return;
    }
    target.emit('click', { intersection: rc.getIntersection(target), cursorEl: gaze });
  }
  function onXrSelect() { gazeSelect(); }
  function setGazeMode(on) {
    gazeMode = on;
    const gaze = $('#gaze');
    gaze.setAttribute('visible', on);
    gaze.setAttribute('raycaster', 'enabled', on);
    const session = scene.xrSession;
    if (session) {
      session.removeEventListener('select', onXrSelect);
      if (on) session.addEventListener('select', onXrSelect);
    }
  }
  if (scene.canvas) scene.canvas.addEventListener('touchend', gazeSelect);
  else scene.addEventListener('loaded', () => scene.canvas.addEventListener('touchend', gazeSelect), { once: true });

  scene.addEventListener('enter-vr', () => {
    showJoystick(false);
    const useGaze = DEVICE === 'phone';
    setGazeMode(useGaze);
    setHandRays(!useGaze);
    ['#composer', '#detail', '#panel', '#upload', '#itemMenu', '#adjust', '#section', '#boothForm', '#avatarSheet'].forEach((s) => { if (!$(s).hidden) closeSheet(s); });
    if (useGaze) vrToast('Aim the ring and press the Cardboard button', 3500);
    else vrToast(me.muted ? 'Mic off - press A or X to talk' : 'Mic on', 2500);
  });
  scene.addEventListener('exit-vr', () => {
    if (TOUCH_UI && joined) showJoystick(true);
    setGazeMode(false);
    setHandRays(false);
    closeVrKeyboard(); closeVrPanel();
  });

  // ---------------- scene wiring ----------------
  // Soft sky: deeper blue overhead fading into the hazy horizon (matches the fog colour).
  function paintSky() {
    const sky = $('#sky');
    const mesh = sky && sky.getObject3D('mesh');
    if (!mesh) return;
    const cv = document.createElement('canvas');
    cv.width = 4; cv.height = 512;
    const g = cv.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, '#79b5e5');
    grad.addColorStop(0.32, '#a9d6f6');
    grad.addColorStop(0.5, '#e3eef6');
    grad.addColorStop(1, '#e3eef6');
    g.fillStyle = grad; g.fillRect(0, 0, 4, 512);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    mesh.material.map = tex;
    mesh.material.color.set('#ffffff');
    mesh.material.toneMapped = false;
    mesh.material.needsUpdate = true;
  }

  function wireScene() {
    if (window.VSNLook) VSNLook.setup(scene);
    paintSky();
    buildVenue(); // build the hall first so its boards and pedestals get wired below
    document.querySelectorAll('.pinnable').forEach((n) => n.addEventListener('click', (e) => onSurfaceClick(e, null)));
    // Floor and pedestals: tap / click / aim there to walk to that spot (and step onto it).
    $('#floor').addEventListener('click', onFloorClick);
    refreshRaycasters();
  }

  $('#micBtn').addEventListener('click', () => setMuted(!me.muted));
  $('#addBtn').addEventListener('click', addAtCenter);
  $('#uploadBtn').addEventListener('click', openUpload);
  $('#objectsBtn').addEventListener('click', showObjects);
  $('#shareBtn').addEventListener('click', showShare);
  $('#peopleBtn').addEventListener('click', showPeople);
  $('#helpBtn').addEventListener('click', showHelp);
  window.addEventListener('pagehide', () => { joined = false; stopCamera(); if (ws) ws.close(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

  async function boot() {
    VSNAvatar.load(); // start downloading the avatar models while people are in the lobby
    await loadConfig();
    initLobby();
    if (scene.hasLoaded) wireScene(); else scene.addEventListener('loaded', wireScene, { once: true });
  }
  boot();

  window.vsn = { me, peers, notes, items, props, get board() { return board; }, boothLinks, booths: BOOTHS, send, get room() { return ROOM; } };
})();
