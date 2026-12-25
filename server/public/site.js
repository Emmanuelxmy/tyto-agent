// Plays Bobby's demo from the big black bar. While it plays, the app's dust
// moves with whoever is talking and their words show under it. Without this
// script the page still works: the player and transcript are plain HTML.
(() => {
  const $ = (id) => document.getElementById(id);
  const audio = $('audio'), bar = $('play'), stage = $('stage'), canvas = $('dust');

  // The recording opens with a second of quiet, so VoiceOver can finish saying
  // "Pause, button" before Bobby starts. Times below don't count it.
  const QUIET = 1;

  // When each line starts, in seconds.
  const LECTURE = '“New Lecture by Rabbi Daniel Glatstein: Amazing Divrei Torah,”';
  const LINES = [
    [0, 'Bobby', "Hi, my name is Bobby, and I'd like to do a little demonstration of the voice-first email client called Tyto."],
    [12.1, 'Tyto', 'After the tone, say, “Check my email.”'],
    [17.8, 'Bobby', 'Check my email.'],
    [21.2, 'Tyto', 'Nothing new in your main inbox, but you have one unread email in Updates.'],
    [26.6, 'Bobby', 'Check Updates email.'],
    [32.0, 'Tyto', `You have one unread email in Updates. One: TorahAnytime Following, ${LECTURE} two minutes ago.`],
    [42.5, 'Bobby', 'Delete email.'],
    [48.4, 'Tyto', `Move TorahAnytime Following's email, ${LECTURE} to the trash?`],
    [57.4, 'Bobby', 'Yes.'],
    [60.2, 'Tyto', 'Moved to the trash. Say “undo” to bring it back.'],
    [65.7, 'Bobby', 'Do I have any other emails?'],
    [72.0, 'Tyto', "You're all caught up. No unread email."],
    [75.7, 'Bobby', 'Thank you. Goodbye.'],
    [81.2, 'Tyto', 'Bye for now.'],
    [84.8, 'Bobby', 'Send email to Emmanuel.'],
    [93.6, 'Tyto', 'To Emmanuel Maclaren-Yansouni. Go ahead.'],
    [97.2, 'Bobby', "I am doing a little demonstration of T-Y-T-O, so I will send that to you once I'm done with it."],
    [108.7, 'Bobby', 'Thank you very much again for everything.'],
    [111.2, 'Bobby', "I hope you have a good day, and if I don't talk to you before then, I hope you enjoy your holidays."],
    [120.3, 'Tyto', 'To Emmanuel Maclaren-Yansouni. Subject: Tyto demonstration and happy holidays.'],
    [125.8, 'Tyto', "“Hi Emmanuel, I am doing a little demonstration of Tyto, so I will send that to you once I'm done with it."],
    [131.8, 'Tyto', 'Thank you very much again for everything.'],
    [133.9, 'Tyto', "I hope you have a good day, and if I don't talk to you before then, I hope you enjoy your holidays.”"],
    [139.3, 'Tyto', 'Send it, or change it?'],
    [142.4, 'Bobby', 'Send it.'],
    [145.8, 'Tyto', 'Sent to Emmanuel Maclaren-Yansouni.'],
    [149.5, 'Bobby', 'Goodbye.'],
    [151.7, 'Tyto', 'Bye for now.'],
  ];
  // How loud the recording is, ten times a second, 0 to 9.
  const LOUD = '010000078878888688877200037978666979779878798777505998410000000007867998731499874078789700038888200477510003656320000000000000057776776420078764007744657756430000000005400000000000188488788863000212332002200000000000777577667876675870076767565566467656665783000000044000000000005894382896537788734656302231222222234433445532122177667677578676777775200778768675377762004778877777878776577876321577758656676744675656465100000000530000069985300666542000000000000000000000011222122222222255562268776877877548777786650047788777878687765767764345777586566764007556768720000000440000001698441000000130000000000000675767775871088707666647655642300000006730000001020000000000089898889877776331000000000000000000000000001111221111111111889676773300676667656530000000044000400986870077875200000000000000000000000001011111111000774677510000000000001422100000005789888107999998500003799688997653000000000000000000000000000000000000000000000011000000077776677577786643200777774300000000550131112107998999799989888698888409997300769979888678859987200000007899827887887789889816786876158678679887830000001977799795789786978475000789489974849874000685988289458673888760058789378747764444310000000000000000000001001113311127768767757778775431088687600778868677885667676877778314885786575007877776777677885668778876887675667787777566561138577777777747745553101787676887888766878677677776887431686667677767757677007755640258776755000000004300000023542100000000000000000000000000007876657556535556665431000000055100000068887401220000000000000055334420000';
  const loudAt = (t) => Number(LOUD[Math.floor((t - QUIET) * 10)] || 0) / 9;
  const lineAt = (t) => { let i = 0; while (i + 1 < LINES.length && LINES[i + 1][0] + QUIET <= t) i++; return i; };

  // ── The bar and the words ──
  const idle = [$('who').textContent, $('said').textContent];
  const PROBLEM = "The recording didn't play. There's another player and a transcript further down.";
  let started = false;
  const show = (who, said) => {
    if ($('said').textContent === said && $('who').textContent === who) return;
    $('who').textContent = who;
    $('said').textContent = said;
  };
  const refresh = () => {
    const playing = !audio.paused && !audio.ended;
    $('play-icon').toggleAttribute('hidden', playing);
    $('pause-icon').toggleAttribute('hidden', !playing);
    $('play-label').textContent = playing ? 'Pause' : started ? 'Keep listening' : 'Hear Bobby use Tyto';
    $('play-length').hidden = started;
    if (!started) return show(...idle);
    const [, who, said] = LINES[lineAt(audio.currentTime)];
    show(who, said);
  };
  bar.hidden = false;
  bar.addEventListener('click', () => {
    if (audio.paused || audio.ended) {
      $('problem').textContent = '';
      audio.play().catch(() => {
        show('Something went wrong', PROBLEM);
        $('problem').textContent = PROBLEM;
      });
    }
    else audio.pause();
  });
  audio.addEventListener('play', () => { started = true; refresh(); wake(); });
  audio.addEventListener('pause', refresh);
  audio.addEventListener('timeupdate', refresh);
  audio.addEventListener('ended', () => { started = false; refresh(); });

  // ── The dust ──
  let wake = () => {};
  const gl = window.TytoDust && canvas.getContext('webgl', { alpha: false, antialias: false });
  if (!gl) { canvas.hidden = true; return; }

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let dust, grains = TytoDust.GRAINS, seen = true, raf = 0, last = 0, drawn = 0, lastTouch = performance.now(), beat = 0, slow = 0;

  const fit = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    // Words first, dust second, as in the app (src/ui/layout.ts).
    const top = $('top');
    const horizon = Math.min(0.9, Math.max(0.5 * h, top.offsetTop + top.offsetHeight + 36) / h);
    // Wider screens need bigger grains to look as dense.
    const scale = dpr * Math.min(1.9, Math.max(1, Math.sqrt(w / 420)));
    if (!dust) dust = new TytoDust.DustRenderer(gl, horizon, scale);
    dust.scale = scale;
    dust.horizon = horizon;
    dust.setHorizon(horizon);
    wake();
  };

  const frame = (now) => {
    raf = 0;
    const playing = !audio.paused && !audio.ended;
    if (!seen || document.hidden) return;
    if (!playing && !dust.moving && now - lastTouch > 4500) return; // nothing moves by itself for more than five seconds
    raf = requestAnimationFrame(frame);
    const every = calm.matches ? 100 : playing || dust.moving ? 15 : 48;
    if (now - drawn < every) return;
    const dt = Math.min(0.1, (now - (last || now)) / 1000);
    last = drawn = now;
    let phase = 'idle', level = 0;
    if (playing) {
      const t = audio.currentTime, i = lineAt(t);
      level = loudAt(t);
      if (LINES[i][1] === 'Bobby') {
        const next = LINES[i + 1];
        const waiting = next && next[1] === 'Tyto' && t - QUIET - LINES[i][0] > 1 && [0, 1, 2, 3, 4, 5].every((k) => loudAt(t - k / 10) < 0.25);
        phase = waiting ? 'thinking' : 'listening';
      } else {
        phase = 'speaking';
        if (level > 0.45 && now - beat > 260) { beat = now; dust.word(); }
      }
    }
    const before = performance.now();
    dust.frame(dt, { phase, level, calm: calm.matches }, grains);
    slow = performance.now() - before > 10 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 8 && grains > 17000) { grains = Math.round(grains * 0.7); slow = 0; }
  };
  wake = () => { lastTouch = performance.now(); if (!raf) { last = 0; raf = requestAnimationFrame(frame); } };

  try { fit(); } catch (e) { canvas.hidden = true; return; }
  let sized = '';
  new ResizeObserver(() => {
    const now = `${canvas.clientWidth}x${canvas.clientHeight}`;
    if (now === sized) return;
    sized = now;
    fit();
  }).observe(canvas);
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) wake(); }).observe(stage);
  document.addEventListener('visibilitychange', wake);
  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || calm.matches) return;
    dust.tap(e.clientX / stage.clientWidth);
    wake();
  });
  canvas.addEventListener('webglcontextlost', () => { canvas.hidden = true; wake = () => {}; cancelAnimationFrame(raf); });
})();
