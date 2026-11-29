// Hermetic backend mock for E2E tests. Intercepts every /api/** call so the suite
// runs without a live FastAPI server — the health check passes immediately
// and card metadata (mana cost, roles, price) is available for the stack views.
//
// Card images are inline SVG data URIs (no external network), colored by identity so
// columns read distinctly in screenshots.

const MOCK_CARDS = {
  "Sol Ring":             { mana_cost: "{1}",        cmc: 1, type_line: "Artifact",                                  roles: ["Ramp"],       price_usd: 1.99,  color_identity: [] },
  "Command Tower":        { mana_cost: "",           cmc: 0, type_line: "Land",                                      roles: [],             price_usd: 0.25,  color_identity: [] },
  "Arcane Signet":        { mana_cost: "{1}",        cmc: 1, type_line: "Artifact",                                  roles: ["Ramp"],       price_usd: 0.99,  color_identity: [] },
  "Swords to Plowshares": { mana_cost: "{W}",        cmc: 1, type_line: "Instant",                                   roles: ["Removal"],    price_usd: 1.50,  color_identity: ["W"] },
  "Counterspell":         { mana_cost: "{U}{U}",     cmc: 2, type_line: "Instant",                                   roles: ["Protection"], price_usd: 1.20,  color_identity: ["U"] },
  "Cultivate":            { mana_cost: "{2}{G}",     cmc: 3, type_line: "Sorcery",                                   roles: ["Ramp"],       price_usd: 0.50,  color_identity: ["G"] },
  "Kodama's Reach":       { mana_cost: "{2}{G}",     cmc: 3, type_line: "Sorcery",                                   roles: ["Ramp"],       price_usd: 0.75,  color_identity: ["G"] },
  "Rhystic Study":        { mana_cost: "{2}{U}",     cmc: 3, type_line: "Enchantment",                               roles: ["Draw"],       price_usd: 25.0,  color_identity: ["U"] },
  "Smothering Tithe":     { mana_cost: "{3}{W}",     cmc: 4, type_line: "Enchantment",                               roles: ["Ramp"],       price_usd: 20.0,  color_identity: ["W"] },
  "Deepglow Skate":       { mana_cost: "{4}{U}",     cmc: 5, type_line: "Creature — Fish",                          roles: ["Draw"],       price_usd: 3.0,   color_identity: ["U"] },
  "Atraxa, Praetors' Voice": { mana_cost: "{G}{W}{U}{B}", cmc: 4, type_line: "Legendary Creature — Phyrexian Angel Horror", roles: ["Commander"], price_usd: 12.0, color_identity: ["W", "U", "B", "G"] },
  "Lightning Bolt":       { mana_cost: "{R}",        cmc: 1, type_line: "Instant",                                   roles: ["Removal"],    price_usd: 2.50,  color_identity: ["R"] },
  "Malakir Rebirth":      { mana_cost: "{B}",        cmc: 1, type_line: "Instant // Land",                           roles: ["Protection"], price_usd: 1.10,  color_identity: ["B"] },
};

const COLOR_FILL = { W: "#d9d2b8", U: "#3a6ea5", B: "#2b2724", R: "#a83a2a", G: "#2f7d4f" };

function fillFor(ci) {
  if (!ci || ci.length === 0) return "#6b6f78";
  if (ci.length > 1) return "#b08d3a";
  return COLOR_FILL[ci[0]] || "#6b6f78";
}

function dataImg(ci) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='180' height='251'><rect width='100%' height='100%' fill='${fillFor(ci)}'/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// "Bulk 1" to "Bulk 99": generated cards for a 100-card deck (the performance specs). Types,
// roles and colours cycle so the deck groups into several columns of different heights.
const BULK_TYPES = ["Creature — Mock", "Instant", "Sorcery", "Artifact", "Enchantment"];
const BULK_ROLES = [["Ramp"], ["Removal"], ["Draw"], ["Protection"], []];
const BULK_COLORS = [["W"], ["U"], ["B"], ["R"], ["G"], []];
function bulkCard(name) {
  const m = /^Bulk (\d+)$/.exec(name);
  if (!m) return null;
  const n = Number(m[1]);
  return {
    mana_cost: `{${(n % 5) + 1}}`, cmc: (n % 5) + 1, type_line: BULK_TYPES[n % 5], roles: BULK_ROLES[n % 5],
    price_usd: 0.25 + (n % 7), color_identity: BULK_COLORS[n % 6],
  };
}

// Cards with a second face: the card modal shows its flip button for these.
const MOCK_BACKS = { "Malakir Rebirth": { type_line: "Land", color_identity: ["B"] } };

function cardPayload(name) {
  const m = MOCK_CARDS[name] || bulkCard(name);
  if (!m) return { name, found: false, image: null, thumb: null };
  const img = dataImg(m.color_identity);
  const back = MOCK_BACKS[name];
  return {
    name, found: true, image: img, thumb: img, art_crop: img,
    type_line: m.type_line, mana_cost: m.mana_cost, color_identity: m.color_identity,
    cmc: m.cmc, price_usd: m.price_usd, rarity: "rare", is_mdfc: false, roles: m.roles,
    ...(back && { back_image: dataImg(back.color_identity), back_type_line: back.type_line }),
  };
}

export async function mockBackend(page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (data) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });

    if (path.endsWith("/api/health")) {
      return json({ status: "ok", warmed: true, data_as_of: "2026-01-01", ai_available: true, ai_budget_remaining_pct: 100, ai_calls_this_month: 0 });
    }
    if (path.endsWith("/api/cards/image")) {
      const name = url.searchParams.get("name");
      const names = url.searchParams.get("names");
      if (names) {
        const images = {};
        for (const n of names.split("|").map((s) => s.trim()).filter(Boolean)) images[n] = cardPayload(n);
        return json({ images });
      }
      return json(cardPayload(name || ""));
    }
    if (path.endsWith("/api/cards/search")) {
      const results = Object.keys(MOCK_CARDS).map((n) => {
        const c = cardPayload(n);
        return { name: c.name, type_line: c.type_line, cmc: c.cmc, prices: { usd: c.price_usd.toFixed(2) } };
      });
      return json({ count: results.length, results });
    }
    if (path.endsWith("/api/commanders/search")) {
      return json({ results: [cardPayload("Atraxa, Praetors' Voice")] });
    }
    if (path.endsWith("/api/commanders/directory")) {
      return json({
        as_of: "2026-01-01",
        commanders: [
          {
            name: "Atraxa, Praetors' Voice", slug: "atraxa-praetors-voice",
            color_identity: ["W", "U", "B", "G"], mana_cost: "{G}{W}{U}{B}", cmc: 4,
            type_line: "Legendary Creature — Phyrexian Angel Horror",
            oracle_text: "Flying, vigilance, deathtouch, lifelink\nAt the beginning of your end step, proliferate.",
            edhrec_rank: 3, price_usd: 12.0,
            playstyle: "Superfriends counters", difficulty: "Moderate",
            wins_via: ["Combat damage", "Planeswalker ultimates"], themes: ["Proliferate", "+1/+1 counters"],
          },
          {
            name: "Lightning Bolt", slug: "lightning-bolt-cmdr",
            color_identity: ["R"], mana_cost: "{R}", cmc: 1,
            type_line: "Legendary Creature — Mock Goblin",
            oracle_text: "Deal 3 damage to any target.",
            edhrec_rank: 500, price_usd: 2.5,
          },
        ],
      });
    }
    if (path.endsWith("/api/rules/ask/stream")) {
      // Server-sent events: the client reads `data: {json}` lines. Same event
      // shapes as main.py's rules_ask_stream (_ai_call_stream + citations).
      const answer = "Trample lets a creature assign excess combat damage to the player.";
      const body =
        `data: ${JSON.stringify({ status: "streaming", text: answer })}\n\n` +
        `data: ${JSON.stringify({ status: "done", text: answer })}\n\n` +
        `data: ${JSON.stringify({ status: "citations", citations: [{ number: "702.19", text: "Trample is a static ability." }], cards: [] })}\n\n`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    }
    if (path.endsWith("/api/planeswalker/chat/stream")) {
      const reply = "Consider adding [[Lightning Bolt]] for cheap interaction.";
      const body =
        `data: ${JSON.stringify({ status: "streaming", text: reply })}\n\n` +
        `data: ${JSON.stringify({ status: "done", text: reply })}\n\n`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    }
    if (path.endsWith("/api/planeswalker/chat")) {
      // Non-streaming chat — the generator's "describe what you like" route
      // uses it to name one commander from free text.
      return json({ response: "Atraxa, Praetors' Voice" });
    }
    if (path.endsWith("/api/deck/validate-cards")) {
      // Simplified gate: unknown if not a mock card, in_deck if a decklist
      // line names it, else ok. Specs needing off_color/illegal override this.
      const body = route.request().postDataJSON() || {};
      const inDeck = new Set((body.decklist || "").split("\n")
        .map((l) => l.trim().replace(/^\d+\s+/, "").toLowerCase()).filter(Boolean));
      return json({
        identity: null,
        identity_source: "commander",
        results: (body.names || []).map((n) => {
          const status = !MOCK_CARDS[n] ? "unknown" : inDeck.has(n.toLowerCase()) ? "in_deck" : "ok";
          return { input: n, name: status === "unknown" ? null : n, status, reason: "" };
        }),
      });
    }
    if (path.endsWith("/api/deck/composition")) {
      return json({
        format: "commander", is_commander: true,
        categories: [
          { key: "lands", label: "Lands", count: 36, light: 0, target: 36, status: "ok" },
          { key: "ramp", label: "Ramp", count: 9, light: 0, target: 10, status: "ok" },
          { key: "card-draw", label: "Card draw", count: 4, light: 0, target: 10, status: "thin" },
          { key: "removal", label: "Spot removal", count: 7, light: 0, target: 8, status: "ok" },
          { key: "board-wipe", label: "Board wipes", count: 1, light: 1, target: 3, status: "thin" },
        ],
        // The theme reading (audit job 6.1): no tribe for Atraxa, one mechanic group.
        theme: [{ label: "Counters/proliferate synergy", count: 3, creatures: null }],
      });
    }
    if (path.endsWith("/api/deck/import-url")) {
      return json({
        name: "Mock Import",
        decklist: "Commander\n1 Atraxa, Praetors' Voice\nDeck\n1 Sol Ring\n1 Counterspell",
        sideboard: "1 Lightning Bolt",
        format: "commander",
        source: "archidekt",
      });
    }
    if (path.endsWith("/api/deck/analyze")) {
      return json({
        format: "commander", total_cards: 11,
        stats: { avg_cmc: 2.5 },
        // The land floor agrees with composition's Lands target below (audit job 4.1).
        mana: {
          overall_status: "OK", pip_demand_pct: {}, color_balance_status: "PASS",
          viability: {
            status: "PASS", land_status: "PASS", land_count: 36, land_floor: 36,
            sources_status: "PASS", mana_sources: 45, recommended_sources: 44, ramp_count: 9, avg_mv: 2.5,
          },
        },
        legality: { overall_status: "PASS", violations: {} }, // real shape: dict of lists
        bracket: { bracket: 2, name: "Core", game_changers: [], mass_land_denial: [] },
        breakdown: { price_usd: 68.93, prices_as_of: "2026-07-01" },
      });
    }
    if (path.endsWith("/api/deck/recommend")) {
      return json({
        categories: {
          // The real API's rows carry deck counts; the reason line shows num_decks/potential_decks.
          high_synergy: [
            { name: "Lightning Bolt", synergy: 0.92, num_decks: 640, potential_decks: 1000, in_deck: false },
            { name: "Rhystic Study", synergy: 0.85, num_decks: 720, potential_decks: 1000, in_deck: false },
            { name: "Smothering Tithe", synergy: 0.8, num_decks: 510, potential_decks: 1000, in_deck: false },
          ],
        },
      });
    }
    if (path.endsWith("/api/deck/optimize")) {
      return json({
        error: false,
        assessment: "Deck sits at bracket 2 against a bracket-3 target; this pass tightens ramp and draw.",
        changes: [
          { action: "swap", cut: "Cultivate", add: "Lightning Bolt", reason: "Cheap interaction the goals ask for over redundant ramp.", category: "Removal", impact: "high", price_usd: 2.5, cut_price_usd: 0.5, price_delta: 2.0 },
          { action: "cut", cut: "Kodama's Reach", add: null, reason: "Deck is over its card count; weakest duplicate effect.", category: "Ramp", impact: "medium", price_usd: null, cut_price_usd: 0.75, price_delta: -0.75 },
        ],
        model: "mock",
      });
    }
    if (path.endsWith("/api/deck/import-precon")) {
      // Server-side fuzzy match: the real endpoint 404s when nothing scores.
      const q = (url.searchParams.get("name") || "").toLowerCase();
      if (!q || !"necron dynasties".includes(q)) {
        return route.fulfill({
          status: 404, contentType: "application/json",
          body: JSON.stringify({ detail: "No preconstructed deck by that name." }),
        });
      }
      return json({
        name: "Necron Dynasties",
        set: "40K", release: "2022-10-07", type: "Commander Deck",
        commander: "Atraxa, Praetors' Voice",
        decklist: ["1 Sol Ring", "1 Arcane Signet", "1 Counterspell", "20 Swamp", "20 Island"].join("\n"),
        sideboard: "",
        format: "commander",
        alternates: [{ name: "Tyranid Swarm", release: "2022-10-07" }],
        source: "mtgjson",
      });
    }
    if (path.endsWith("/api/deck/wizard/skeleton")) {
      return json({
        error: false,
        commander: {
          name: "Atraxa, Praetors' Voice",
          color_identity: ["W", "U", "B", "G"],
          type_line: "Legendary Creature — Phyrexian Angel Horror",
          oracle_text: "Flying, vigilance, deathtouch, lifelink.",
          keywords: [], mana_cost: "{G}{W}{U}{B}",
        },
        skeleton: {
          staples: [
            { name: "Sol Ring", reason: "format staple" },
            { name: "Arcane Signet", reason: "format staple" },
          ],
          suggested_lands: [
            { name: "Command Tower", reason: "staple" },
            { name: "Plains" }, { name: "Island" }, { name: "Swamp" }, { name: "Forest" },
          ],
          high_synergy: [
            { name: "Deepglow Skate", synergy: 0.92 },
            { name: "Rhystic Study", synergy: 0.71 },
          ],
          top_cards: [
            { name: "Smothering Tithe", synergy: 0.6 },
            { name: "Cultivate", synergy: 0.4 },
          ],
          instants: [
            { name: "Swords to Plowshares", synergy: 0.5 },
            { name: "Counterspell", synergy: 0.45 },
          ],
          sorceries: [{ name: "Kodama's Reach", synergy: 0.3 }],
        },
        bracket: null,
      });
    }
    if (path.endsWith("/api/deck/wizard/narrate")) {
      // Echo the names back one per line, in the "Name: reason" shape the real
      // prompt asks for, so the client-side narration parser is exercised.
      const body = route.request().postDataJSON() || {};
      const names = body.card_names || [];
      return json({
        error: false,
        model: "mock",
        narration: names.map((n) => `- ${n}: Pulls its weight in the ${body.category || "deck"}.`).join("\n"),
      });
    }
    // Improve's free Fill gaps list (audit J3): the same shape plus each role's count.
    if (path.endsWith("/api/deck/fills")) {
      return json({
        error: false,
        model: "mock",
        fills: [
          { category: "Card draw", count: 5, target: 10, pool: [],
            suggestions: [{ name: "Rhystic Study", reason: "Played in 41% of this commander's decks" },
              { name: "Phyrexian Arena", reason: "Top card draw" }] },
          { category: "Removal", count: 6, target: 8, pool: [],
            suggestions: [{ name: "Swords to Plowshares", reason: "Top removal" }] },
        ],
        spare: {},
      });
    }
    if (path.endsWith("/api/deck/ai/fills")) {
      return json({
        error: false,
        model: "mock",
        fills: [{
          category: "Card draw",
          suggestions: [{ name: "Malakir Rebirth", reason: "Cheap protection the draw-thin build wants." }],
          pool: [],
        }],
      });
    }
    if (path.endsWith("/api/deck/ai/strategy")) {
      return json({
        error: false,
        model: "mock",
        strategy: "**Superfriends** — Ramp into planeswalkers and proliferate.",
        archetype: "Superfriends",
        game_plan: "Ramp early, land a planeswalker, then proliferate every turn.",
        synergies: [{ cards: ["Sol Ring", "Arcane Signet"], note: "Fast mana into the first walker." }],
      });
    }
    if (path.endsWith("/api/deck/ai/explain")) {
      const body = route.request().postDataJSON() || {};
      const names = body.card_names || [];
      return json({
        error: false,
        model: "mock",
        explanations: names.map((n) => ({ name: n, explanation: `Rated: pulls its weight for ${n}.` })),
      });
    }
    if (path.endsWith("/api/deck/budget-swaps")) {
      return json({
        // The real API's rules version (insightState.BUDGET_SWAPS_VERSION); a cached
        // answer without it is dropped on reload and fetched again.
        v: 3,
        ranked_by: "commander",
        total_savings: 19.01,
        swaps: [{ card: "Smothering Tithe", price: 20.0, alternative: { name: "Arcane Signet", price: 0.99, commander_pct: 61 } }],
      });
    }
    // Generic fallback for deck analysis / AI endpoints not exercised here.
    return json({});
  });

  // CommanderInput's unconstrained (non-partner) search goes straight to
  // Scryfall now (see lib/scryfall.js), bypassing the /api/** route above
  // entirely — a different host, not a FastAPI path. Without this, any test
  // that types into #cmd-input makes a real live call to api.scryfall.com,
  // quietly breaking the "no network needed" guarantee this suite exists for.
  await page.route("https://api.scryfall.com/cards/search**", async (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q") || "";
    const m = /name:"((?:[^"\\]|\\.)*)"/.exec(q);
    const needle = (m ? m[1].replace(/\\(.)/g, "$1") : "").toLowerCase();
    const matches = Object.keys(MOCK_CARDS).filter((n) => n.toLowerCase().includes(needle));
    if (!matches.length) {
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ object: "error", code: "not_found", details: "no matches" }),
      });
    }
    const data = matches.map((n) => {
      const c = MOCK_CARDS[n];
      return { name: n, type_line: c.type_line, color_identity: c.color_identity, mana_cost: c.mana_cost };
    });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "list", total_cards: data.length, data }),
    });
  });
}
