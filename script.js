/**
 * KICK OFF — League Simulator
 * Pure Vanilla JS Football League Game
 * =====================================
 * Architecture:
 *  - GameState: Central data store synced to LocalStorage
 *  - ClubManager: Club/player CRUD
 *  - FixtureEngine: Round-robin schedule generation
 *  - SimEngine: Match simulation with weighted probabilities
 *  - StandingsEngine: Table calculations
 *  - UIManager: Screen/modal rendering
 *  - StorageManager: LocalStorage persistence
 */

'use strict';

/* ================================================================
   CONSTANTS
   ================================================================ */

const STORAGE_KEY = 'kickoff_v1';

const CLUB_COLORS = [
  '#e63946','#f4a261','#2a9d8f','#457b9d','#e9c46a',
  '#8338ec','#06d6a0','#ff006e','#fb5607','#3a86ff',
  '#ffbe0b','#80b918','#c77dff','#48cae4','#f77f00'
];

const CLUB_BADGES = ['⚽','🦁','🦅','🐺','🔥','⚡','🌟','💎','🏹','🐉','🦊','🦈','🐯','🦏','🌙'];

const POSITIONS = ['FW','MF','DF','GK'];

const GOAL_WEIGHTS = [18, 28, 25, 16, 8, 5]; // 0,1,2,3,4,5 goals

/* ================================================================
   STORAGE MANAGER
   ================================================================ */

const StorageManager = {
  save(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch(e) { console.warn('Save failed:', e); }
  },
  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch(e) { return null; }
  },
  clear() {
    localStorage.removeItem(STORAGE_KEY);
  }
};

/* ================================================================
   GAME STATE
   ================================================================ */

let GS = null; // Global game state

function createFreshState(leagueName, numClubs) {
  return {
    leagueName,
    numClubs,
    season: 1,
    clubs: [],
    fixtures: [],
    standings: {},
    seasonHistory: [],
    setupComplete: false
  };
}

function initStandings(state) {
  state.standings = {};
  for (const club of state.clubs) {
    state.standings[club.id] = { mp:0, w:0, d:0, l:0, gf:0, ga:0 };
  }
}

function saveGame() {
  StorageManager.save(GS);
}

/* ================================================================
   ID GENERATOR
   ================================================================ */

let _idCounter = Date.now();
function genId() { return 'id_' + (_idCounter++).toString(36); }

/* ================================================================
   FIXTURE ENGINE — Round Robin
   ================================================================ */

const FixtureEngine = {
  /**
   * Generate full home+away round-robin fixtures.
   * Uses circle rotation algorithm.
   */
  generate(clubs) {
    const fixtures = [];
    const n = clubs.length;
    const ids = clubs.map(c => c.id);

    // If odd number, add a "bye" slot
    const list = n % 2 === 0 ? [...ids] : [...ids, null];
    const size = list.size || list.length;
    const rounds = size - 1;
    const matchesPerRound = Math.floor(size / 2);

    let mw = 1;
    const homeAway = []; // Store one direction first

    for (let r = 0; r < rounds; r++) {
      for (let m = 0; m < matchesPerRound; m++) {
        const home = list[m];
        const away = list[size - 1 - m];
        if (home && away) {
          homeAway.push({ matchweek: mw, homeId: home, awayId: away });
        }
      }
      mw++;
      // Rotate (keep first element fixed)
      const last = list.splice(size - 1, 1)[0];
      list.splice(1, 0, last);
    }

    // Now generate return fixtures (swap home/away)
    const returnFixtures = homeAway.map(f => ({
      matchweek: f.matchweek + rounds,
      homeId: f.awayId,
      awayId: f.homeId
    }));

    const allRaw = [...homeAway, ...returnFixtures];

    // Build full fixture objects
    for (const raw of allRaw) {
      fixtures.push({
        id: genId(),
        matchweek: raw.matchweek,
        homeId: raw.homeId,
        awayId: raw.awayId,
        played: false,
        homeScore: null,
        awayScore: null,
        events: [] // { type:'goal', clubId, playerId, assistPlayerId }
      });
    }

    return fixtures;
  }
};

/* ================================================================
   SIMULATION ENGINE
   ================================================================ */

const SimEngine = {
  /**
   * Weighted random integer (goals scored).
   * weights = probabilities for 0,1,2,3,4,5
   */
  weightedGoals() {
    const total = GOAL_WEIGHTS.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < GOAL_WEIGHTS.length; i++) {
      r -= GOAL_WEIGHTS[i];
      if (r <= 0) return i;
    }
    return 0;
  },

  randomFrom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  },

  /**
   * Simulate a single match.
   * Returns { homeScore, awayScore, events[] }
   */
  simulate(homeClub, awayClub) {
    // Small home advantage: +15% chance of +1 goal
    let homeScore = this.weightedGoals();
    let awayScore = this.weightedGoals();

    // Home advantage: 30% chance to add 1 goal if away is winning or draw
    if (awayScore >= homeScore && Math.random() < 0.3) homeScore++;

    const events = [];

    const homePlayers = homeClub.players;
    const awayPlayers = awayClub.players;

    // Generate goal events for home team
    events.push(...this.generateGoalEvents(homeClub.id, homePlayers, homeScore));
    // Generate goal events for away team
    events.push(...this.generateGoalEvents(awayClub.id, awayPlayers, awayScore));

    return { homeScore, awayScore, events };
  },

  generateGoalEvents(clubId, players, numGoals) {
    const events = [];
    if (!players.length) return events;

    for (let i = 0; i < numGoals; i++) {
      const scorer = this.randomFrom(players);

      // 70% chance of assist
      let assistPlayer = null;
      if (players.length > 1 && Math.random() < 0.70) {
        const others = players.filter(p => p.id !== scorer.id);
        assistPlayer = others.length ? this.randomFrom(others) : null;
      }

      events.push({
        type: 'goal',
        clubId,
        playerId: scorer.id,
        assistPlayerId: assistPlayer ? assistPlayer.id : null
      });
    }
    return events;
  }
};

/* ================================================================
   STANDINGS ENGINE
   ================================================================ */

const StandingsEngine = {
  /**
   * Apply a match result to standings.
   */
  applyResult(state, fixture) {
    const { homeId, awayId, homeScore, awayScore } = fixture;
    const hs = state.standings;

    hs[homeId].mp++;
    hs[awayId].mp++;
    hs[homeId].gf += homeScore;
    hs[homeId].ga += awayScore;
    hs[awayId].gf += awayScore;
    hs[awayId].ga += homeScore;

    if (homeScore > awayScore) {
      hs[homeId].w++;
      hs[awayId].l++;
    } else if (homeScore < awayScore) {
      hs[awayId].w++;
      hs[homeId].l++;
    } else {
      hs[homeId].d++;
      hs[awayId].d++;
    }
  },

  getPoints(row) {
    return row.w * 3 + row.d;
  },

  getGD(row) {
    return row.gf - row.ga;
  },

  /**
   * Return sorted standings array.
   */
  getSorted(state) {
    return state.clubs.map(club => {
      const row = state.standings[club.id] || { mp:0,w:0,d:0,l:0,gf:0,ga:0 };
      return {
        club,
        ...row,
        pts: this.getPoints(row),
        gd: this.getGD(row)
      };
    }).sort((a, b) => {
      if (b.pts !== a.pts) return b.pts - a.pts;
      if (b.gd  !== a.gd)  return b.gd  - a.gd;
      if (b.gf  !== a.gf)  return b.gf  - a.gf;
      return a.club.name.localeCompare(b.club.name);
    });
  },

  /**
   * Return top scorers.
   */
  getTopScorers(state) {
    return this.getPlayerStats(state, 'goals');
  },

  getTopAssists(state) {
    return this.getPlayerStats(state, 'assists');
  },

  getPlayerStats(state, statKey) {
    const list = [];
    for (const club of state.clubs) {
      for (const player of club.players) {
        list.push({
          player,
          club,
          goals: player.goals,
          assists: player.assists,
          stat: player[statKey]
        });
      }
    }
    return list
      .filter(e => e.stat > 0)
      .sort((a, b) => {
        if (b.stat !== a.stat) return b.stat - a.stat;
        return a.player.name.localeCompare(b.player.name);
      });
  },

  /**
   * Find best player of season (goals + assists).
   */
  getSeasonMVP(state) {
    let best = null, bestScore = -1;
    for (const club of state.clubs) {
      for (const player of club.players) {
        const combined = player.goals + player.assists;
        if (combined > bestScore) {
          bestScore = combined;
          best = { player, club };
        }
      }
    }
    return best;
  }
};

/* ================================================================
   PLAYER STATS UPDATER
   ================================================================ */

function applyEventStats(state, events) {
  for (const ev of events) {
    if (ev.type !== 'goal') continue;
    const club = state.clubs.find(c => c.id === ev.clubId);
    if (!club) continue;
    const scorer = club.players.find(p => p.id === ev.playerId);
    if (scorer) scorer.goals++;
    if (ev.assistPlayerId) {
      const assister = club.players.find(p => p.id === ev.assistPlayerId);
      if (assister) assister.assists++;
    }
  }
}

/* ================================================================
   UI HELPERS
   ================================================================ */

function $(id) { return document.getElementById(id); }

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $(id).classList.add('active');
}

function showModal(id) {
  $(id).removeAttribute('hidden');
}

function hideModal(id) {
  $(id).setAttribute('hidden', '');
}

function showToast(msg, duration = 2200) {
  const t = $('toast');
  t.textContent = msg;
  t.removeAttribute('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.setAttribute('hidden', ''), duration);
}

function makeBadgeEl(club, size = 36) {
  const el = document.createElement('div');
  el.className = 'fixture-badge';
  el.style.width = size + 'px';
  el.style.height = size + 'px';
  el.style.background = club.color + '33';
  el.style.border = '1.5px solid ' + club.color + '66';
  el.style.borderRadius = Math.round(size * 0.25) + 'px';
  el.style.fontSize = Math.round(size * 0.5) + 'px';
  el.textContent = club.badge;
  return el;
}

function getClubById(id) {
  return GS.clubs.find(c => c.id === id);
}

function getPlayerById(clubId, playerId) {
  const club = getClubById(clubId);
  return club ? club.players.find(p => p.id === playerId) : null;
}

function posBadge(pos) {
  const cls = { FW:'pos-fw', MF:'pos-mf', DF:'pos-df', GK:'pos-gk' };
  return `<span class="rank-pos-badge ${cls[pos] || 'pos-mf'}">${pos}</span>`;
}

/* ================================================================
   SETUP FLOW
   ================================================================ */

let setupState = {
  leagueName: '',
  numClubs: 4,
  clubs: [],       // temp clubs being created
  editingClub: null,
  selectedColor: CLUB_COLORS[0],
  selectedBadge: CLUB_BADGES[0],
  tempPlayers: []
};

function initSetupUI() {
  // Number picker
  $('clubs-minus').onclick = () => {
    if (setupState.numClubs > 2) {
      setupState.numClubs--;
      $('clubs-count').textContent = setupState.numClubs;
    }
  };
  $('clubs-plus').onclick = () => {
    if (setupState.numClubs < 10) {
      setupState.numClubs++;
      $('clubs-count').textContent = setupState.numClubs;
    }
  };

  $('btn-start-clubs').onclick = () => {
    const name = $('league-name-input').value.trim();
    if (!name) { showToast('⚠️ Enter a league name'); return; }
    setupState.leagueName = name;
    setupState.clubs = [];
    showSetupPanel('setup-clubs');
    renderCreatedClubs();
  };

  $('btn-add-club').onclick = openAddClubModal;
  $('btn-finish-setup').onclick = finishSetup;
  $('setup-back').onclick = () => showScreen('screen-start');
}

function showSetupPanel(id) {
  document.querySelectorAll('.setup-panel').forEach(p => p.classList.remove('active'));
  $(id).classList.add('active');
}

function renderCreatedClubs() {
  const list = $('clubs-created-list');
  list.innerHTML = '';

  setupState.clubs.forEach((club, i) => {
    const card = document.createElement('div');
    card.className = 'club-created-card';
    card.innerHTML = `
      <div class="club-badge-sm" style="background:${club.color}33;border:1.5px solid ${club.color}66">${club.badge}</div>
      <div class="club-created-info">
        <div class="club-created-name">${club.name}</div>
        <div class="club-created-players">${club.players.length} player${club.players.length !== 1 ? 's' : ''}</div>
      </div>
      <button class="club-created-del" data-idx="${i}">✕</button>
    `;
    list.appendChild(card);
  });

  // Delete club handlers
  list.querySelectorAll('.club-created-del').forEach(btn => {
    btn.onclick = (e) => {
      const idx = parseInt(e.currentTarget.dataset.idx);
      setupState.clubs.splice(idx, 1);
      renderCreatedClubs();
    };
  });

  // Update progress
  const done = setupState.clubs.length;
  const total = setupState.numClubs;
  $('clubs-progress-bar').style.width = Math.min(100, (done / total) * 100) + '%';
  $('clubs-progress-label').textContent = `${done} / ${total} clubs added`;
  $('btn-finish-setup').disabled = done < 2 || done !== total;
  $('btn-add-club').disabled = done >= total;
}

/* ====== ADD CLUB MODAL ====== */
function openAddClubModal() {
  setupState.selectedColor = CLUB_COLORS[Math.floor(Math.random() * CLUB_COLORS.length)];
  setupState.selectedBadge = CLUB_BADGES[Math.floor(Math.random() * CLUB_BADGES.length)];
  setupState.tempPlayers = [];
  $('club-name-input').value = '';

  buildColorPicker();
  buildBadgePicker();
  renderTempPlayers();
  showModal('modal-add-club');
}

function buildColorPicker() {
  const row = $('color-picker-row');
  row.innerHTML = '';
  CLUB_COLORS.forEach(color => {
    const sw = document.createElement('div');
    sw.className = 'color-swatch' + (color === setupState.selectedColor ? ' selected' : '');
    sw.style.background = color;
    sw.onclick = () => {
      setupState.selectedColor = color;
      row.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
      sw.classList.add('selected');
    };
    row.appendChild(sw);
  });
}

function buildBadgePicker() {
  const row = $('badge-picker-row');
  row.innerHTML = '';
  CLUB_BADGES.forEach(badge => {
    const opt = document.createElement('div');
    opt.className = 'badge-option' + (badge === setupState.selectedBadge ? ' selected' : '');
    opt.textContent = badge;
    opt.onclick = () => {
      setupState.selectedBadge = badge;
      row.querySelectorAll('.badge-option').forEach(o => o.classList.remove('selected'));
      opt.classList.add('selected');
    };
    row.appendChild(opt);
  });
}

function renderTempPlayers() {
  const list = $('players-list');
  list.innerHTML = '';
  setupState.tempPlayers.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'player-row';
    row.innerHTML = `
      <input type="text" value="${p.name}" placeholder="Player name..." maxlength="20" data-pi="${i}" class="player-name-in" />
      <select class="player-pos-select" data-pi="${i}" class="player-pos-in">
        ${POSITIONS.map(pos => `<option ${pos === p.position ? 'selected' : ''}>${pos}</option>`).join('')}
      </select>
      <button class="player-del-btn" data-pi="${i}">✕</button>
    `;
    list.appendChild(row);
  });

  list.querySelectorAll('.player-name-in').forEach(inp => {
    inp.oninput = (e) => {
      setupState.tempPlayers[parseInt(e.target.dataset.pi)].name = e.target.value.trim();
    };
  });
  list.querySelectorAll('.player-pos-select').forEach(sel => {
    sel.onchange = (e) => {
      setupState.tempPlayers[parseInt(e.target.dataset.pi)].position = e.target.value;
    };
  });
  list.querySelectorAll('.player-del-btn').forEach(btn => {
    btn.onclick = (e) => {
      setupState.tempPlayers.splice(parseInt(e.target.dataset.pi), 1);
      renderTempPlayers();
    };
  });

  $('btn-add-player').style.display = setupState.tempPlayers.length >= 5 ? 'none' : '';
}

$('btn-add-player').onclick = () => {
  if (setupState.tempPlayers.length >= 5) { showToast('Max 5 players per club'); return; }
  setupState.tempPlayers.push({ name: '', position: 'FW', goals: 0, assists: 0 });
  renderTempPlayers();
};

$('btn-cancel-club').onclick = () => hideModal('modal-add-club');

$('btn-save-club').onclick = () => {
  const clubName = $('club-name-input').value.trim();
  if (!clubName) { showToast('⚠️ Club name required'); return; }

  // Check duplicate club name
  if (setupState.clubs.some(c => c.name.toLowerCase() === clubName.toLowerCase())) {
    showToast('⚠️ Club name already used'); return;
  }

  // Validate players
  const players = [];
  const usedNames = new Set();
  for (const p of setupState.tempPlayers) {
    if (!p.name) { showToast('⚠️ Fill all player names'); return; }
    if (usedNames.has(p.name.toLowerCase())) { showToast('⚠️ Duplicate player name'); return; }
    usedNames.add(p.name.toLowerCase());
    players.push({ id: genId(), name: p.name, position: p.position, goals: 0, assists: 0 });
  }

  setupState.clubs.push({
    id: genId(),
    name: clubName,
    color: setupState.selectedColor,
    badge: setupState.selectedBadge,
    players
  });

  hideModal('modal-add-club');
  renderCreatedClubs();
  showToast(`✅ ${clubName} added!`);
};

function finishSetup() {
  if (setupState.clubs.length !== setupState.numClubs) {
    showToast(`Add exactly ${setupState.numClubs} clubs`); return;
  }

  // Create game state
  GS = createFreshState(setupState.leagueName, setupState.numClubs);
  GS.clubs = setupState.clubs;
  GS.fixtures = FixtureEngine.generate(GS.clubs);
  initStandings(GS);
  GS.setupComplete = true;
  saveGame();

  showGameScreen();
}

/* ================================================================
   GAME SCREEN
   ================================================================ */

function showGameScreen() {
  $('game-season-badge').textContent = 'Season ' + GS.season;
  $('game-league-name').textContent = GS.leagueName;
  showScreen('screen-game');
  renderActiveTab();
}

// Tab navigation
document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    $('tab-' + btn.dataset.tab).classList.add('active');
    renderActiveTab();
  };
});

function getActiveTab() {
  const active = document.querySelector('.nav-btn.active');
  return active ? active.dataset.tab : 'matches';
}

function renderActiveTab() {
  const tab = getActiveTab();
  if (tab === 'matches')    renderFixturesTab();
  if (tab === 'standings')  renderStandingsTab();
  if (tab === 'scorers')    renderScorersTab();
  if (tab === 'assists')    renderAssistsTab();
}

/* ====== FIXTURES TAB ====== */
function renderFixturesTab() {
  const panel = $('tab-matches');
  panel.innerHTML = '';

  // Group fixtures by matchweek
  const byMW = {};
  for (const fx of GS.fixtures) {
    if (!byMW[fx.matchweek]) byMW[fx.matchweek] = [];
    byMW[fx.matchweek].push(fx);
  }

  const maxMW = Math.max(...Object.keys(byMW).map(Number));

  for (let mw = 1; mw <= maxMW; mw++) {
    if (!byMW[mw]) continue;
    const section = document.createElement('div');
    section.className = 'matchweek-section';
    section.innerHTML = `
      <div class="matchweek-header">
        <div class="matchweek-label">Matchweek ${mw}</div>
        <div class="matchweek-line"></div>
      </div>
    `;
    for (const fx of byMW[mw]) {
      section.appendChild(buildFixtureCard(fx));
    }
    panel.appendChild(section);
  }
}

function buildFixtureCard(fx) {
  const home = getClubById(fx.homeId);
  const away = getClubById(fx.awayId);
  if (!home || !away) return document.createElement('div');

  const card = document.createElement('div');
  card.className = 'fixture-card ' + (fx.played ? 'played' : 'unplayed');

  const homeBadge = makeBadgeEl(home, 36);
  const awayBadge = makeBadgeEl(away, 36);

  const scoreHTML = fx.played
    ? `<div class="fixture-score">${fx.homeScore} – ${fx.awayScore}</div>
       <div class="fixture-status status-played">FT</div>`
    : `<div class="fixture-vs">VS</div>
       <div class="fixture-status status-upcoming">PLAY</div>
       <div class="fixture-tap-hint">tap to simulate</div>`;

  card.innerHTML = `
    <div class="fixture-team home">
      <div class="fixture-badge" style="background:${home.color}33;border:1.5px solid ${home.color}66;font-size:18px;width:36px;height:36px;border-radius:9px;display:flex;align-items:center;justify-content:center">${home.badge}</div>
      <div class="fixture-name">${home.name}</div>
    </div>
    <div class="fixture-center">
      ${scoreHTML}
    </div>
    <div class="fixture-team away">
      <div class="fixture-badge" style="background:${away.color}33;border:1.5px solid ${away.color}66;font-size:18px;width:36px;height:36px;border-radius:9px;display:flex;align-items:center;justify-content:center">${away.badge}</div>
      <div class="fixture-name">${away.name}</div>
    </div>
  `;

  if (!fx.played) {
    card.onclick = () => openMatchModal(fx.id);
  }

  return card;
}

/* ====== MATCH MODAL ====== */
let _currentMatchId = null;

function openMatchModal(fixtureId) {
  const fx = GS.fixtures.find(f => f.id === fixtureId);
  if (!fx || fx.played) return;

  _currentMatchId = fixtureId;
  const home = getClubById(fx.homeId);
  const away = getClubById(fx.awayId);

  $('match-modal-mw').textContent = 'Matchweek ' + fx.matchweek;

  // Home
  $('modal-home-badge').style.cssText = `background:${home.color}33;border:2px solid ${home.color}66;border-radius:14px;width:56px;height:56px;display:flex;align-items:center;justify-content:center;font-size:28px`;
  $('modal-home-badge').textContent = home.badge;
  $('modal-home-name').textContent = home.name;

  // Away
  $('modal-away-badge').style.cssText = `background:${away.color}33;border:2px solid ${away.color}66;border-radius:14px;width:56px;height:56px;display:flex;align-items:center;justify-content:center;font-size:28px`;
  $('modal-away-badge').textContent = away.badge;
  $('modal-away-name').textContent = away.name;

  $('modal-score').textContent = '? – ?';
  $('modal-status').textContent = 'Tap to simulate';
  $('match-events-wrap').setAttribute('hidden', '');
  $('match-modal-actions').innerHTML = `
    <button class="btn-ghost" id="btn-cancel-match">Cancel</button>
    <button class="btn-primary" id="btn-simulate-match">⚡ Simulate</button>
  `;

  $('btn-cancel-match').onclick = () => hideModal('modal-match');
  $('btn-simulate-match').onclick = () => runSimulation(fx, home, away);

  showModal('modal-match');
}

function runSimulation(fx, home, away) {
  $('btn-simulate-match').disabled = true;
  $('modal-status').textContent = '⚽ Simulating...';

  // Small delay for effect
  setTimeout(() => {
    const result = SimEngine.simulate(home, away);

    // Update fixture
    fx.played = true;
    fx.homeScore = result.homeScore;
    fx.awayScore = result.awayScore;
    fx.events = result.events;

    // Update standings
    StandingsEngine.applyResult(GS, fx);

    // Update player stats
    applyEventStats(GS, result.events);

    // Display result
    $('modal-score').textContent = `${result.homeScore} – ${result.awayScore}`;

    // Score color feedback
    if (result.homeScore > result.awayScore) {
      $('modal-home-name').style.color = 'var(--green)';
      $('modal-away-name').style.color = 'var(--text-muted)';
    } else if (result.awayScore > result.homeScore) {
      $('modal-away-name').style.color = 'var(--green)';
      $('modal-home-name').style.color = 'var(--text-muted)';
    } else {
      $('modal-home-name').style.color = 'var(--draw)';
      $('modal-away-name').style.color = 'var(--draw)';
    }

    $('modal-status').textContent = 'Full Time';

    // Render events
    renderMatchEvents(result.events, home, away);
    $('match-events-wrap').removeAttribute('hidden');

    // Replace buttons with just Close
    $('match-modal-actions').innerHTML = `<button class="btn-primary full" id="btn-close-match">Done ✓</button>`;
    $('btn-close-match').onclick = () => {
      hideModal('modal-match');
      saveGame();
      renderActiveTab();
      checkSeasonComplete();
    };
  }, 600);
}

function renderMatchEvents(events, home, away) {
  const homeEvents = events.filter(e => e.clubId === home.id);
  const awayEvents = events.filter(e => e.clubId === away.id);

  const homeEl = $('match-events-home');
  const awayEl = $('match-events-away');
  homeEl.innerHTML = '';
  awayEl.innerHTML = '';

  function renderSide(el, evs, clubId) {
    if (evs.length === 0) {
      el.innerHTML = '<div class="match-event" style="color:var(--text-muted);font-size:12px">No goals</div>';
      return;
    }
    evs.forEach(ev => {
      const scorer = getPlayerById(clubId, ev.playerId);
      const assister = ev.assistPlayerId ? getPlayerById(clubId, ev.assistPlayerId) : null;
      const div = document.createElement('div');
      div.className = 'match-event';
      div.innerHTML = `
        <div class="match-event-goal">
          <span class="goal-icon">⚽</span>
          <span>${scorer ? scorer.name : '?'}</span>
        </div>
        <div class="match-event-assist">${assister ? '🎯 ' + assister.name : ''}</div>
      `;
      el.appendChild(div);
    });
  }

  renderSide(homeEl, homeEvents, home.id);
  renderSide(awayEl, awayEvents, away.id);
}

/* ====== STANDINGS TAB ====== */
function renderStandingsTab() {
  const panel = $('tab-standings');
  panel.innerHTML = '';
  const sorted = StandingsEngine.getSorted(GS);

  if (!sorted.length) return;

  // Leader card
  const leader = sorted[0];
  const leaderCard = document.createElement('div');
  leaderCard.className = 'standings-leader-card';
  leaderCard.innerHTML = `
    <div class="leader-trophy">🏆</div>
    <div class="leader-info">
      <div class="leader-label">League Leader</div>
      <div class="leader-name">${leader.club.badge} ${leader.club.name}</div>
    </div>
    <div style="text-align:center">
      <div class="leader-pts">${leader.pts}</div>
      <div class="leader-pts-label">PTS</div>
    </div>
  `;
  panel.appendChild(leaderCard);

  // Table
  const tableWrap = document.createElement('div');
  tableWrap.className = 'standings-table-wrap';

  // Header
  const header = document.createElement('div');
  header.className = 'standings-row header';
  header.innerHTML = `
    <div class="header-cell">#</div>
    <div class="header-cell ht">Team</div>
    <div class="header-cell">MP</div>
    <div class="header-cell">W</div>
    <div class="header-cell">D</div>
    <div class="header-cell">L</div>
    <div class="header-cell">GF</div>
    <div class="header-cell">GA</div>
    <div class="header-cell">GD</div>
    <div class="header-cell">PTS</div>
  `;
  tableWrap.appendChild(header);

  sorted.forEach((row, i) => {
    const tr = document.createElement('div');
    tr.className = 'standings-row' + (i === 0 ? ' leader-row' : '');
    tr.innerHTML = `
      <div class="s-pos">${i + 1}</div>
      <div class="s-team">
        <div class="s-team-badge" style="background:${row.club.color}33;border:1px solid ${row.club.color}66">${row.club.badge}</div>
        <span class="s-team-name">${row.club.name}</span>
      </div>
      <div class="s-mp">${row.mp}</div>
      <div class="s-w" style="color:var(--green)">${row.w}</div>
      <div class="s-d" style="color:var(--draw)">${row.d}</div>
      <div class="s-l" style="color:var(--red)">${row.l}</div>
      <div class="s-gf">${row.gf}</div>
      <div class="s-ga">${row.ga}</div>
      <div class="s-gd" style="color:${row.gd > 0 ? 'var(--green)' : row.gd < 0 ? 'var(--red)' : 'inherit'}">${row.gd > 0 ? '+' : ''}${row.gd}</div>
      <div class="s-pts">${row.pts}</div>
    `;
    tableWrap.appendChild(tr);
  });

  panel.appendChild(tableWrap);
}

/* ====== SCORERS TAB ====== */
function renderScorersTab() {
  const panel = $('tab-scorers');
  panel.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'ranking-header';
  header.innerHTML = `
    <div class="ranking-header-icon">⚽</div>
    <div class="ranking-header-info">
      <h3>Top Scorers</h3>
      <p>Golden Boot Rankings</p>
    </div>
  `;
  panel.appendChild(header);

  const scorers = StandingsEngine.getTopScorers(GS);
  if (!scorers.length) {
    panel.innerHTML += `<div class="empty-state"><span class="empty-state-icon">⚽</span><p>No goals scored yet. Simulate some matches!</p></div>`;
    return;
  }

  const medals = ['🥇','🥈','🥉'];
  scorers.forEach((entry, i) => {
    const card = document.createElement('div');
    card.className = 'ranking-card';
    card.style.animationDelay = (i * 40) + 'ms';
    card.innerHTML = `
      <div class="rank-medal">${medals[i] || (i + 1)}</div>
      <div class="rank-info">
        <div class="rank-name">${entry.player.name}</div>
        <div class="rank-club">
          <span>${entry.club.badge} ${entry.club.name}</span>
          ${posBadge(entry.player.position)}
        </div>
      </div>
      <div class="rank-stat">${entry.goals}</div>
    `;
    panel.appendChild(card);
  });
}

/* ====== ASSISTS TAB ====== */
function renderAssistsTab() {
  const panel = $('tab-assists');
  panel.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'ranking-header';
  header.innerHTML = `
    <div class="ranking-header-icon">🎯</div>
    <div class="ranking-header-info">
      <h3>Top Assists</h3>
      <p>Playmaker Rankings</p>
    </div>
  `;
  panel.appendChild(header);

  const assists = StandingsEngine.getTopAssists(GS);
  if (!assists.length) {
    panel.innerHTML += `<div class="empty-state"><span class="empty-state-icon">🎯</span><p>No assists yet. Simulate some matches!</p></div>`;
    return;
  }

  const medals = ['🥇','🥈','🥉'];
  assists.forEach((entry, i) => {
    const card = document.createElement('div');
    card.className = 'ranking-card';
    card.style.animationDelay = (i * 40) + 'ms';
    card.innerHTML = `
      <div class="rank-medal">${medals[i] || (i + 1)}</div>
      <div class="rank-info">
        <div class="rank-name">${entry.player.name}</div>
        <div class="rank-club">
          <span>${entry.club.badge} ${entry.club.name}</span>
          ${posBadge(entry.player.position)}
        </div>
      </div>
      <div class="rank-stat">${entry.assists}</div>
    `;
    panel.appendChild(card);
  });
}

/* ================================================================
   SEASON COMPLETE
   ================================================================ */

function checkSeasonComplete() {
  const allPlayed = GS.fixtures.every(f => f.played);
  if (!allPlayed) return;

  // Short delay so fixture screen updates first
  setTimeout(showSeasonCompleteModal, 400);
}

function showSeasonCompleteModal() {
  const sorted = StandingsEngine.getSorted(GS);
  const champion = sorted[0];
  const scorers = StandingsEngine.getTopScorers(GS);
  const assists = StandingsEngine.getTopAssists(GS);
  const mvp = StandingsEngine.getSeasonMVP(GS);

  $('season-modal-num').textContent = `Season ${GS.season} · ${GS.leagueName}`;

  // Champion card
  $('champion-card').innerHTML = `
    <div class="champion-badge">${champion.club.badge}</div>
    <div class="champion-label">🏆 CHAMPIONS</div>
    <div class="champion-name">${champion.club.name}</div>
    <div class="champion-pts">${champion.pts}</div>
    <div class="champion-pts-label">POINTS</div>
  `;

  // Golden boot
  const topScorer = scorers[0];
  $('award-golden-boot').innerHTML = topScorer ? `
    <span class="award-icon">🥾</span>
    <div class="award-label">Golden Boot</div>
    <div class="award-name">${topScorer.player.name}</div>
    <div class="award-club">${topScorer.club.badge} ${topScorer.club.name}</div>
    <div class="award-stat">${topScorer.goals} ⚽</div>
  ` : `<span class="award-icon">🥾</span><div class="award-label">Golden Boot</div><div class="award-name">None</div>`;

  // Top assist
  const topAssist = assists[0];
  $('award-top-assist').innerHTML = topAssist ? `
    <span class="award-icon">🎯</span>
    <div class="award-label">Playmaker</div>
    <div class="award-name">${topAssist.player.name}</div>
    <div class="award-club">${topAssist.club.badge} ${topAssist.club.name}</div>
    <div class="award-stat">${topAssist.assists} 🎯</div>
  ` : `<span class="award-icon">🎯</span><div class="award-label">Playmaker</div><div class="award-name">None</div>`;

  // Archive to history
  GS.seasonHistory.push({
    season: GS.season,
    leagueName: GS.leagueName,
    champion: { name: champion.club.name, badge: champion.club.badge, pts: champion.pts },
    topScorer: topScorer ? { name: topScorer.player.name, club: topScorer.club.name, goals: topScorer.goals } : null,
    topAssist: topAssist ? { name: topAssist.player.name, club: topAssist.club.name, assists: topAssist.assists } : null,
    mvp: mvp ? { name: mvp.player.name, club: mvp.club.name, goals: mvp.player.goals, assists: mvp.player.assists } : null,
    standings: sorted.map(r => ({ name: r.club.name, pts: r.pts, w: r.w, d: r.d, l: r.l }))
  });

  saveGame();
  showModal('modal-season');
}

/* ====== NEXT SEASON ====== */
$('btn-next-season').onclick = () => {
  hideModal('modal-season');
  startNextSeason();
};

$('btn-view-history-from-modal').onclick = () => {
  hideModal('modal-season');
  openHistoryModal();
};

function startNextSeason() {
  GS.season++;

  // Reset player stats
  for (const club of GS.clubs) {
    for (const player of club.players) {
      player.goals = 0;
      player.assists = 0;
    }
  }

  // Reset fixtures and standings
  GS.fixtures = FixtureEngine.generate(GS.clubs);
  initStandings(GS);

  saveGame();
  showGameScreen();
  showToast(`🚀 Season ${GS.season} begins!`);
}

/* ================================================================
   HISTORY MODAL
   ================================================================ */

function openHistoryModal() {
  const list = $('history-list');
  list.innerHTML = '';

  if (!GS.seasonHistory.length) {
    list.innerHTML = '<div class="empty-state"><span class="empty-state-icon">📜</span><p>No completed seasons yet.</p></div>';
  } else {
    [...GS.seasonHistory].reverse().forEach(h => {
      const item = document.createElement('div');
      item.className = 'history-item';
      item.innerHTML = `
        <div class="history-season-label">${h.leagueName} · Season ${h.season}</div>
        <div class="history-champion">
          <span>${h.champion.badge || '🏆'}</span>
          <span>${h.champion.name}</span>
          <span style="font-size:12px;color:var(--gold-dim);margin-left:auto">${h.champion.pts} pts</span>
        </div>
        ${h.topScorer ? `<div class="history-mvp">⚽ ${h.topScorer.name} — ${h.topScorer.goals} goals</div>` : ''}
        ${h.topAssist ? `<div class="history-mvp">🎯 ${h.topAssist.name} — ${h.topAssist.assists} assists</div>` : ''}
      `;
      list.appendChild(item);
    });
  }

  showModal('modal-history');
}

$('btn-close-history').onclick = () => hideModal('modal-history');
$('btn-history').onclick = () => openHistoryModal();

/* ================================================================
   SAVE / RESET
   ================================================================ */

$('btn-save-game').onclick = () => {
  saveGame();
  showToast('💾 Game saved!');
};

$('btn-reset-game').onclick = () => openConfirm(
  '🔄',
  'Reset Game?',
  'All data will be erased. This cannot be undone.',
  () => {
    StorageManager.clear();
    GS = null;
    showScreen('screen-start');
    updateStartMenu();
  }
);

/* ================================================================
   CONFIRM MODAL
   ================================================================ */

let _confirmCallback = null;

function openConfirm(icon, title, msg, onConfirm) {
  $('confirm-icon').textContent = icon;
  $('confirm-title').textContent = title;
  $('confirm-msg').textContent = msg;
  _confirmCallback = onConfirm;
  showModal('modal-confirm');
}

$('btn-confirm-cancel').onclick = () => hideModal('modal-confirm');
$('btn-confirm-ok').onclick = () => {
  hideModal('modal-confirm');
  if (_confirmCallback) _confirmCallback();
  _confirmCallback = null;
};

/* ================================================================
   START MENU
   ================================================================ */

function updateStartMenu() {
  const saved = StorageManager.load();
  if (saved && saved.setupComplete) {
    $('btn-load-game').style.display = '';
    $('btn-history').style.display = saved.seasonHistory && saved.seasonHistory.length ? '' : 'none';
  } else {
    $('btn-load-game').style.display = 'none';
    $('btn-history').style.display = 'none';
  }
}

$('btn-new-game').onclick = () => {
  const saved = StorageManager.load();
  if (saved && saved.setupComplete) {
    openConfirm(
      '⚠️',
      'Start New Game?',
      'Your existing save will be erased.',
      () => { showScreen('screen-setup'); initSetupUI(); }
    );
  } else {
    showScreen('screen-setup');
    initSetupUI();
  }
};

$('btn-load-game').onclick = () => {
  GS = StorageManager.load();
  if (GS) showGameScreen();
  else showToast('No save found');
};

/* ================================================================
   INIT
   ================================================================ */

function init() {
  updateStartMenu();
  showScreen('screen-start');
}

init();
