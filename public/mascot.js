/* mascot.js（window.RiverEyeMascot）：吉祥物「秧仔」（白腹秧雞）。
 * 3D：程式產生的模型（球面變形、圓環、圓角方塊）＋WebGL2 卡通著色與描邊；沒有套件、模型檔或貼圖，沒有 WebGL2 就不出現。
 *   每個關節、表情與配件是一條彈簧，動作只改目標；彈簧停了就不再繪製（靜止零影格）。呼吸是 canvas 的 CSS 動畫，只在合成器。
 *   rig(canvas, 尺寸) 對外開放：同一隻鳥也能畫在別處。
 * 停點（STOPS）：每個畫面一個，各有姿態（ledge 從停點後面探頭、雙翅搭在邊上；sit 坐在停點邊上；stand 站著）、配件、待機動作與台詞。
 *   站的地方大秧仔就大一點、按鈕上小一點（scale、sizeOn）；沒有固定停點的畫面隨機找不擋字的地方站（roam、nook），都擋字就站在分頁列上等。
 *   秧仔與泡泡、特效插在停點元素前面、跟著內容捲動；ledge 的停點擋在牠前面（.yz-front）。
 * 換畫面：app.js 的 show 先 leave（記下現在的位置）再 view；在 body 的固定層用隨機的走法（拋物線、連跳、小跑步、飛、滑翔、空翻）過去，
 *   落地放回停點的其中一端、換上那裡的配件。原本不在畫面上就用隨機的方式出場；去沒有停點的畫面、開始讀文章時揮手飛出畫面。
 *   2D 的秧仔（index.html 的 #yz2d）是介面裡的平面版：開場跳進網站的那隻就在原地變成這裡的 3D（.yz-stand）。
 * 反應：listen(對話框, 取 analyser)、found(物種名)（listen.js）；cheer()（report.js 送出、教學完成）；think(回答中, 工具)（chat.js：
 *   問問河的主人，空白對話站在歡迎區、話說在旁邊的對話框；回答時依工具拿望遠鏡、地圖、相機、筆記本…）。首頁第一次到問要不要帶你逛（新手教學）。
 * 互動：點牠每次反應不同、會叫（WebAudio 合成的鳥叫）；一直戳會不耐煩、警告，再戳就飛走，過一下從畫面外飛回來（有時先偷看），摸一摸就消氣；
 *   長按撫摸、拖動抓起來丟（只在畫面四邊反彈、落在分頁列像彈簧床；輕輕放下就站在下面的方塊上；在空中一按就接住；抓著用力搖會暈）、
 *   按牠站的方塊會被震起來、搖手機站不穩（Android）、轉頭看你點的地方（有滑鼠時跟著游標；來回磨會癢、停在身上會啄游標）、捲太快會晃；
 *   捲動時飛起來跟著畫面，停下來找看得到、不擋東西的地方站。畫面上的提醒（岸上記錄、AI 可能出錯、加到主畫面）與連線狀態（tell）由牠說；
 *   問問河打字時看著你、打到「秧仔」會應；換深淺色、捲到底、讀完文章回來都有反應。待機小動作（坐在邊上晃腳、黃昏清晨叫）、整點報時、
 *   偶爾自言自語，久沒動伸懶腰睡著（深夜比較快），睡夠了自己醒來。
 * 外觀選單可以關（rivereye-mascot=off）：揮手飛走，打開時飛回來；減少動態時不跳、不待機、沒有特效。 */
(function () {
  'use strict';
  var KEY = 'rivereye-mascot', SIZE = 100, SINK = 24, FOOT = -1.13;
  var root = document.documentElement;
  var reduce = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ---------- 3D：模型、著色、彈簧 ---------- */
  function rig(canvas, size) {
    var gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    if (!gl) return null;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = canvas.height = Math.round(size * dpr);

    // 矩陣（column-major）
    function id() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    function mul(a, b) {
      var o = new Float32Array(16);
      for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) { var s = 0; for (var k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; }
      return o;
    }
    function chain() { var m = arguments[0]; for (var i = 1; i < arguments.length; i++) m = mul(m, arguments[i]); return m; }
    function T(x, y, z) { var m = id(); m[12] = x; m[13] = y; m[14] = z; return m; }
    function S(x, y, z) { var m = id(); m[0] = x; m[5] = y == null ? x : y; m[10] = z == null ? x : z; return m; }
    function Rx(a) { var m = id(), c = Math.cos(a), s = Math.sin(a); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; }
    function Ry(a) { var m = id(), c = Math.cos(a), s = Math.sin(a); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; }
    function Rz(a) { var m = id(), c = Math.cos(a), s = Math.sin(a); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; }
    function nrm(m) { // 法向量矩陣＝左上 3×3 的餘因子矩陣（縮放都是正的，方向與逆轉置相同）
      var a00 = m[0], a10 = m[1], a20 = m[2], a01 = m[4], a11 = m[5], a21 = m[6], a02 = m[8], a12 = m[9], a22 = m[10];
      return new Float32Array([a11 * a22 - a12 * a21, -(a01 * a22 - a02 * a21), a01 * a12 - a02 * a11,
        -(a10 * a22 - a12 * a20), a00 * a22 - a02 * a20, -(a00 * a12 - a02 * a10),
        a10 * a21 - a11 * a20, -(a00 * a21 - a01 * a20), a00 * a11 - a01 * a10]);
    }
    function persp(fov, n, f) { var m = new Float32Array(16), t = 1 / Math.tan(fov / 2); m[0] = t; m[5] = t; m[10] = (f + n) / (n - f); m[11] = -1; m[14] = 2 * f * n / (n - f); return m; }
    function look(e, c) {
      var z = [e[0] - c[0], e[1] - c[1], e[2] - c[2]], zl = Math.sqrt(z[0] * z[0] + z[1] * z[1] + z[2] * z[2]);
      z = [z[0] / zl, z[1] / zl, z[2] / zl];
      var xl = Math.sqrt(z[2] * z[2] + z[0] * z[0]), x = [z[2] / xl, 0, -z[0] / xl];
      var y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
      function d(a) { return a[0] * e[0] + a[1] * e[1] + a[2] * e[2]; }
      return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -d(x), -d(y), -d(z), 1]);
    }

    /* 著色：柔和的卡通光影＋邊緣光＋反向外殼描邊。材質（uMat）：0 一般、1 頭（白臉、紅冠、腮紅）、2 身體（白肚）、
     * 4 不打光（亮點）、5 亮面（眼睛、鏡片）、6 正面畫「≈」（三角巾、筆電背蓋）、
     * 7 地圖（uK 是三折的哪一折）、8 書頁、9 脖子（前白後灰）、10 羽毛與葉子的中軸 */
    var VS = '#version 300 es\nlayout(location=0) in vec3 aP;\nlayout(location=1) in vec3 aN;\nuniform mat4 uVP, uM;\nuniform mat3 uNM;\nuniform vec3 uEye;\nuniform float uOut;\nout vec3 vN, vL, vV;\n'
      + 'void main() { vec4 w = uM * vec4(aP, 1.0); vec3 n = normalize(uNM * aN); w.xyz += n * uOut; vN = n; vL = aP; vV = uEye - w.xyz; gl_Position = uVP * w; }';
    var FS = '#version 300 es\nprecision highp float;\nin vec3 vN, vL, vV;\nuniform vec3 uC, uLine, uRimC, uLight;\nuniform int uMat;\nuniform float uOut, uRim, uBlush, uK;\nout vec4 o;\n'
      + 'const vec3 DARK = vec3(0.32, 0.32, 0.36); const vec3 WHITE = vec3(0.985, 0.97, 0.94); const vec3 RED = vec3(0.89, 0.34, 0.27); const vec3 PINK = vec3(0.97, 0.6, 0.6);\n'
      + 'const vec3 RUFOUS = vec3(0.71, 0.4, 0.23); const vec3 PAPER = vec3(0.97, 0.95, 0.88);\n'
      + 'float inside(float d) { float w = fwidth(d) * 0.75 + 1e-4; return smoothstep(-w, w, d); }\n'
      + 'void main() {\n'
      + '  if (uOut > 0.0) { o = vec4(uLine, 1.0); return; }\n'
      + '  if (uMat == 4) { o = vec4(uC, 1.0); return; }\n'
      + '  vec3 c = uC; float gloss = 0.2; vec3 p = normalize(vL); float front = step(0.0, vL.z);\n'
      + '  if (uMat == 1) {\n'
      + '    c = mix(DARK, WHITE, inside(p.z * 0.6 - p.y + 0.25));\n'
      + '    float sw = 0.16 + 0.08 * smoothstep(0.1, 0.45, p.y);\n'
      + '    c = mix(c, RED, inside(min(1.0 - length(vec2(p.x / sw, (p.y - 0.3) / 0.24)), p.z - 0.55)));\n'
      + '    float ck = 0.12 + 0.05 * uBlush - min(distance(p, vec3(0.66, -0.3, 0.69)), distance(p, vec3(-0.66, -0.3, 0.69)));\n'
      + '    c = mix(c, PINK, smoothstep(-0.04, 0.05, ck) * (0.45 + 0.5 * uBlush));\n'
      + '  } else if (uMat == 2) {\n'
      + '    c = mix(DARK, WHITE, inside(p.z - 0.12 * p.y - 0.3));\n'
      + '    c = mix(c, RUFOUS, smoothstep(-0.06, 0.1, min(-p.z - 0.45, -p.y - 0.25)));\n'
      + '  } else if (uMat == 5) { gloss = 0.75;\n'
      + '  } else if (uMat == 6) {\n'
      + '    float a = abs(vL.y - 0.18 - 0.16 * sin(vL.x * 7.0)), b = abs(vL.y + 0.2 - 0.16 * sin(vL.x * 7.0));\n'
      + '    c = mix(c, vec3(0.96, 0.98, 0.94), inside(min(0.1 - min(a, b), 0.55 - abs(vL.x))) * front);\n'
      + '  } else if (uMat == 7) {\n'
      + '    gloss = 0.05; c = PAPER; vec2 m = vec2(vL.x / 3.0 + uK, vL.y);\n'
      + '    float g = max(1.0 - smoothstep(0.25, 0.42, length(m - vec2(-0.55, 0.45))), 1.0 - smoothstep(0.2, 0.38, length(m - vec2(0.5, -0.5))));\n'
      + '    c = mix(c, vec3(0.64, 0.8, 0.52), g * front);\n'
      + '    c = mix(c, vec3(0.44, 0.68, 0.88), inside(0.1 - abs(m.y + 0.05 - 0.35 * sin(m.x * 3.0 + 0.6))) * front);\n'
      + '  } else if (uMat == 8) {\n'
      + '    gloss = 0.05; c = PAPER;\n'
      + '    float l = 0.5 - abs(fract(vL.y * 3.5) - 0.5);\n'
      + '    c = mix(c, vec3(0.7, 0.72, 0.75), inside(0.07 - l) * step(abs(vL.x), 0.7) * step(abs(vL.y), 0.78) * front);\n'
      + '  } else if (uMat == 9) {\n'
      + '    c = mix(DARK, WHITE, inside(p.z + 0.15));\n'
      + '  } else if (uMat == 10) {\n'
      + '    c = mix(c, c * 0.72, inside(0.08 - abs(vL.x)) * step(-0.85, vL.y));\n'
      + '  }\n'
      + '  vec3 n = normalize(vN), v = normalize(vV), L = normalize(uLight);\n'
      + '  vec3 col = c * mix(0.7, 1.04, smoothstep(-0.35, 0.5, dot(n, L)));\n'
      + '  col += uRimC * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.4) * uRim;\n'
      + '  col += pow(clamp(dot(n, normalize(L + v)), 0.0, 1.0), 40.0) * gloss;\n'
      + '  o = vec4(min(col, 1.0), 1.0);\n'
      + '}';
    function shader(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
    var prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    var u = {};
    ['uVP', 'uM', 'uNM', 'uEye', 'uOut', 'uC', 'uLine', 'uRimC', 'uLight', 'uMat', 'uRim', 'uBlush', 'uK'].forEach(function (n) { u[n] = gl.getUniformLocation(prog, n); });

    // 幾何：網格的法向量由三角形面積加權平均，接縫與極點的重複頂點共用
    function upload(P, I) {
      var n = new Float32Array(P.length), i, k;
      for (i = 0; i < I.length; i += 3) {
        var a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
        var ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
        var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        [a, b, c].forEach(function (j) { n[j] += nx; n[j + 1] += ny; n[j + 2] += nz; });
      }
      var same = {};
      for (i = 0; i < P.length; i += 3) {
        k = Math.round(P[i] * 1e4) + ',' + Math.round(P[i + 1] * 1e4) + ',' + Math.round(P[i + 2] * 1e4);
        var s = same[k] || (same[k] = [0, 0, 0, []]);
        s[0] += n[i]; s[1] += n[i + 1]; s[2] += n[i + 2]; s[3].push(i);
      }
      Object.keys(same).forEach(function (key) {
        var s = same[key], l = Math.sqrt(s[0] * s[0] + s[1] * s[1] + s[2] * s[2]) || 1;
        s[3].forEach(function (j) { n[j] = s[0] / l; n[j + 1] = s[1] / l; n[j + 2] = s[2] / l; });
      });
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      [new Float32Array(P), n].forEach(function (d, loc) {
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
      });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(I), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao: vao, n: I.length };
    }
    function grid(cols, rows, at) {
      var P = [], I = [], r, k;
      for (r = 0; r <= rows; r++) for (k = 0; k <= cols; k++) Array.prototype.push.apply(P, at(r / rows, k / cols));
      for (r = 0; r < rows; r++) for (k = 0; k < cols; k++) { var a = r * (cols + 1) + k, b = a + cols + 1; I.push(a, b, a + 1, b, b + 1, a + 1); }
      return upload(P, I);
    }
    function ball(seg, ring, f) {
      return grid(seg, ring, function (v, w) {
        var th = v * Math.PI, ph = w * 2 * Math.PI, s = Math.sin(th), x = -s * Math.sin(ph), y = Math.cos(th), z = -s * Math.cos(ph);
        return f ? f(x, y, z) : [x, y, z];
      });
    }
    function torus(R, r, seg, side, arc, rz) { // rz：剖面在法向的厚度（沒給就是圓的）
      return grid(side, seg, function (a, b) {
        var t = a * arc, q = b * 2 * Math.PI;
        return [(R + r * Math.cos(q)) * Math.cos(t), (R + r * Math.cos(q)) * Math.sin(t), (rz || r) * Math.sin(q)];
      });
    }
    function pw(v, e) { return v < 0 ? -Math.pow(-v, e) : Math.pow(v, e); }
    var G = {
      ball: ball(22, 14),
      small: ball(12, 8),
      head: ball(44, 32),
      body: ball(40, 28, function (x, y, z) { var g = 1 - 0.08 * y; return [x * g, y, z * g * (1 + 0.08 * Math.max(z, 0))]; }), // 下面圓胖、胸口飽滿
      wing: ball(20, 14, function (x, y, z) { var w = Math.pow((y + 1) / 2, 0.45); return [x * w, y, z * w]; }), // 上寬下尖
      feather: ball(14, 10, function (x, y, z) { var w = Math.pow(Math.max(0, 1 - y * y), y < 0 ? 0.75 : 0.35); return [x * w, y, z * w]; }), // 尖端（+y）圓、根部細：尾羽、飛羽、葉子
      beak: ball(20, 12, function (x, y, z) { var w = 1 - 0.9 * Math.pow((z + 1) / 2, 1.15); return [x * w, y * w, z]; }),
      tri: ball(16, 12, function (x, y, z) { return [x * (0.12 + 0.44 * (y + 1)), y, z]; }), // 三角巾：上寬下尖
      slab: ball(16, 12, function (x, y, z) { return [pw(x, 0.25), pw(y, 0.25), pw(z, 0.25)]; }), // 圓角方塊
      can: ball(16, 10, function (x, y, z) { return [x, pw(y, 0.2), z]; }), // 圓柱
      fluff: ball(24, 16, function (x, y, z) { var n = 1 + 0.09 * Math.sin(x * 9 + y * 4) * Math.sin(y * 11 - z * 6) + 0.05 * Math.sin(z * 15 + x * 7); return [x * n, y * n, z * n]; }),
      ring: torus(1, 0.14, 28, 8, 2 * Math.PI),
      rim: torus(1, 0.05, 40, 6, 2 * Math.PI), // 細的圈：帽沿、鏡筒口
      hoop: torus(1, 0.07, 30, 8, Math.PI), // 半圈：耳機頭帶、背帶、背繩
      scarf: torus(0.5, 0.05, 40, 12, 2 * Math.PI, 0.12), // 扁的布條
      arc: torus(1, 0.38, 14, 8, Math.PI) // 閉著的眼睛：∩ 開心、倒過來 ∪ 安詳
    };

    function hex(h) { return [1, 3, 5].map(function (i) { return parseInt(h.slice(i, i + 2), 16) / 255; }); }
    var C = {
      dark: hex('#4b4c56'), tail: hex('#b4653b'), tail2: hex('#9b5432'), leg: hex('#f0b33c'), beak: hex('#f6bc3a'), beak2: hex('#e3a52f'), mouth: hex('#c4574c'),
      scarf: hex('#8db35c'), scarf2: hex('#7a9e4c'), eye: hex('#1b181a'), hl: [1, 1, 1],
      phone: hex('#84a9d6'), cup: hex('#6a8cbc'), cushion: hex('#3d4350'),
      hat: hex('#e6cf98'), hatBand: hex('#8a6a45'), pack: hex('#c9a26a'), flap: hex('#a9824f'), pocket: hex('#b8925c'), strap: hex('#7d5d3c'), metal: hex('#cfd3d8'), mat: hex('#8fa58f'),
      cover: hex('#3f7f8c'), ribbon: hex('#d9534f'), laptop: hex('#c9ced6'), keys: hex('#5d6470'), screen: hex('#2b3340'),
      lens: hex('#cfe6f5'), grip: hex('#3e3a38'), brass: hex('#c9a14a'), wood: hex('#8a5a3a'), fluff: hex('#8d8f95'), rec: hex('#e5483f'),
      leaf: hex('#78ad4d'), kraft: hex('#c8a57a'), pencil: hex('#f2c94c'), eraser: hex('#f08fa0'), cam: hex('#3f6f7a'), camDark: hex('#2b3036')
    };
    var LINE = hex('#2c2321'), RIMC = [0.75, 0.88, 1], rim = 0.1;
    var EYE = [0, 1.0, 10], VP = mul(persp(20.5 * Math.PI / 180, 1, 30), look(EYE, [0, 0.42, 0])), LIGHT = [-0.45, 0.8, 0.6], OUT = 0.055;

    // 彈簧：x 現在、t 目標；動作只改 t。DEF 是各參數預設的硬度與阻尼（配件用會回彈的那組，像彈出來）
    var DEF = { blink: [1100, 0.9], happy: [420, 0.8], calm: [420, 0.8], wide: [520, 0.45], squash: [340, 0.4], tail: [520, 0.35], page: [70, 0.95], lid: [180, 0.7], edge: [300, 1] };
    ['phones', 'hat', 'pack', 'book', 'laptop', 'bino', 'mag', 'mic', 'map', 'leaf', 'cam', 'note'].forEach(function (k) { DEF[k] = [260, 0.42]; });
    var REST = {
      y: 0, yaw: 0, lean: 0, roll: 0, squash: 1, hy: 0, hp: 0, hr: 0, blink: 1, happy: 0, calm: 0, wide: 1, beak: 0, blush: 0.6,
      wingL: 0.25, wingR: 0.25, wfL: 0, wfR: 0, wtL: 0.25, wtR: 0.25, legL: 0, legR: 0, tail: 0, edge: 0,
      phones: 0, hat: 0, pack: 0, book: 0, page: 0, laptop: 0, lid: 0, bino: 0, mag: 0, mic: 0, map: 0, leaf: 0, cam: 0, note: 0
    };
    var P = {}, off = {}, drivers = [];
    Object.keys(REST).forEach(function (k) { var d = DEF[k] || [200, 0.55]; P[k] = { x: REST[k], v: 0, t: REST[k], k: d[0], c: 2 * Math.sqrt(d[0]) * d[1] }; off[k] = 0; });

    /* 秧仔的樣子：可愛、但一眼看得出是鳥（原創造型設定）。鳥的特徵靠的是輪廓：大而尖、突出頭部輪廓的黃嘴，
     * 紅色額甲在嘴的根部上方；從身體後面翹出來的紅褐扇形尾羽；帶三根飛羽的翅膀；細腳與長腳趾。可愛靠的是臉：
     * 大頭、大眼睛（在頭的側前方，側身時近的那隻正對你）、亮點、腮紅。白臉白胸、深灰的頭頂與背、尾下紅褐；
     * 綠色圍巾與側邊的「≈」三角巾。預設側身約 37 度（停點的 face），嘴朝側邊。 */
    function build() {
      var v = {}, L = [], s, i;
      Object.keys(P).forEach(function (k) { v[k] = P[k].x + off[k]; });
      function add(g, m, c, mat, bare, k) { L.push([g, m, c, mat || 0, bare, k || 0]); }
      var R = chain(T(0, v.y + FOOT, 0), Ry(v.yaw), Rx(v.lean), Rz(v.roll), S(1 / Math.sqrt(v.squash), v.squash, 1 / Math.sqrt(v.squash)), T(0, -FOOT, 0));
      add(G.body, chain(R, T(0, -0.2, -0.04), Rx(-0.3), S(0.66, 0.6, 0.68)), C.dark, 2);
      var tf = chain(R, T(0, -0.32, -0.6), Rx(-0.55 + v.tail));
      for (i = -2; i <= 2; i++) add(G.feather, chain(tf, Rz(i * 0.26), T(0, 0.32, 0), S(0.11, 0.36, 0.035)), i % 2 ? C.tail2 : C.tail, 10);
      for (s = -1; s <= 1; s += 2) {
        var hip = chain(R, T(s * 0.2, -0.68, 0.05), Rx(s < 0 ? v.legL : v.legR));
        add(G.can, chain(hip, T(0, -0.21, 0), S(0.045, 0.22, 0.045)), C.leg);
        var foot = chain(hip, T(0, -0.43, 0.02));
        for (i = -1; i <= 1; i++) add(G.small, chain(foot, Ry(i * 0.55 + s * 0.12), T(0, 0, 0.13), S(0.038, 0.032, 0.16)), C.leg);
        add(G.small, chain(foot, T(0, 0, -0.08), S(0.032, 0.03, 0.09)), C.leg);
      }
      var hands = [];
      for (s = -1; s <= 1; s += 2) { // 翅膀（示意圖的重點）：大大的扇形，像一隻手。掌＋四根圓圓的飛羽，輪廓是一個個圓弧；
        // 長在肩膀、緊貼圍巾下面。wing 張開、wf 往前、wt 翻面（0 掌面朝前，約 1.3 平貼在身側）
        var w = chain(R, T(s * 0.48, 0.2, 0.05), Rz(s * (0.3 + (s < 0 ? v.wingL : v.wingR))), Rx(-(s < 0 ? v.wfL : v.wfR)), Ry(s * (s < 0 ? v.wtL : v.wtR)));
        add(G.ball, chain(w, T(s * 0.14, -0.38, -0.02), S(0.35, 0.44, 0.08)), C.dark);
        for (i = 0; i < 4; i++) add(G.ball, chain(w, T(s * 0.14, -0.62, 0.025 * i), Rz(s * ((i - 1.5) * 0.34 + 0.15)), T(0, -0.21, 0), S(0.13, 0.27, 0.06)), C.dark); // 一根根前後錯開：描邊畫出飛羽之間的分隔線
        hands.push(chain(w, T(s * 0.17, -0.98, 0.04)));
      }
      add(G.scarf, chain(R, T(0, 0.12, 0.1), Rx(0.35 + Math.PI / 2), S(1.1, 1.1, 0.85)), C.scarf);
      add(G.tri, chain(R, T(0.06, -0.16, 0.66), Ry(0.12), Rx(-0.4), S(0.38, 0.32, 0.05)), C.scarf, 6); // 胸前的大三角巾（示意圖的招牌）
      for (s = -1; s <= 1; s += 2) add(G.feather, chain(R, T(s * 0.08, 0.16, -0.44), Rx(0.6), Rz(s * 0.5 + Math.PI), S(0.07, 0.15, 0.035)), C.scarf2);
      if (v.pack > 0.02) { // 背包：主袋、前口袋、袋蓋與扣環、捲起來的睡墊；背帶從肩膀繞到胸前
        var pk = chain(R, T(0, -0.12, -0.6), Rx(-0.12), S(v.pack * 0.85));
        add(G.slab, chain(pk, S(0.42, 0.44, 0.22)), C.pack);
        add(G.slab, chain(pk, T(0, -0.14, -0.2), S(0.3, 0.18, 0.06)), C.pocket);
        add(G.slab, chain(pk, T(0, 0.3, -0.04), S(0.4, 0.14, 0.24)), C.flap);
        add(G.slab, chain(pk, T(0, 0.22, -0.27), S(0.06, 0.05, 0.015)), C.metal);
        add(G.can, chain(pk, T(0, 0.54, 0.02), Rz(Math.PI / 2), S(0.13, 0.44, 0.13)), C.mat);
        for (s = -1; s <= 1; s += 2) {
          add(G.ring, chain(pk, T(s * 0.24, 0.54, 0.02), Ry(Math.PI / 2), S(0.145, 0.145, 0.25)), C.strap);
          add(G.hoop, chain(R, T(s * 0.4, -0.08, -0.04), Ry(Math.PI / 2), S(0.36, 0.32, 0.45)), C.strap);
        }
      }

      var H = chain(R, T(0, 0.76, 0.2), Ry(v.hy), Rx(v.hp), Rz(v.hr));
      add(G.head, chain(H, S(0.8, 0.76, 0.8)), C.dark, 1);
      var open = Math.max(0, v.blink * (1 - Math.min(1, v.happy + v.calm)));
      for (s = -1; s <= 1; s += 2) {
        var e = chain(H, T(s * 0.62, 0.052, 0.484), Ry(s * 0.91));
        if (open > 0.03) {
          var eo = chain(e, S(v.wide, open * v.wide, 1));
          add(G.ball, chain(eo, S(0.13, 0.16, 0.055)), C.eye, 5, true);
          if (open > 0.5) {
            add(G.small, chain(eo, T(-0.04, 0.055, 0.05), S(0.05, 0.05, 0.022)), C.hl, 4, true);
            add(G.small, chain(eo, T(0.04, -0.06, 0.05), S(0.024, 0.024, 0.011)), C.hl, 4, true);
          }
        }
        if (v.happy > 0.03) add(G.arc, chain(e, T(0, -0.035, 0.045), S(0.095 * v.happy, 0.085 * v.happy, 0.05)), C.eye, 5, true);
        if (v.calm > 0.03) add(G.arc, chain(e, T(0, 0.035, 0.045), Rz(Math.PI), S(0.095 * v.calm, 0.07 * v.calm, 0.05)), C.eye, 5, true);
      }
      var bk = chain(H, T(0, -0.06, 0.72), Rx(-0.05));
      add(G.beak, chain(bk, T(0, 0, 0.14), S(0.2, 0.15, 0.4)), C.beak);
      add(G.beak, chain(bk, T(0, -0.075, 0.05), Rx(v.beak), T(0, 0, 0.1), S(0.16, 0.08, 0.32)), C.beak2);
      if (v.beak > 0.05) add(G.ball, chain(bk, T(0, -0.06, 0.1), S(0.14, 0.06, 0.24)), C.mouth, 0, true);
      if (v.phones > 0.02) { // 耳機：罩在耳朵（眼睛後面），頭帶跨過頭頂
        var ph = chain(H, T(0, 0.02, -0.12), Rx(-0.15), S(v.phones));
        add(G.hoop, chain(ph, S(0.86, 0.84, 1)), C.phone);
        for (s = -1; s <= 1; s += 2) {
          add(G.ring, chain(ph, T(s * 0.77, 0, 0), Ry(Math.PI / 2), S(0.2, 0.23, 0.32)), C.cushion);
          add(G.can, chain(ph, T(s * 0.87, 0, 0), Rz(Math.PI / 2), S(0.22, 0.075, 0.24)), C.cup);
        }
      }
      if (v.hat > 0.02) { // 探險帽：圓頂、帽沿、帽帶上插一根羽毛
        var ht = chain(H, T(0, 0.62, -0.05), Rx(-0.12), Rz(0.1), S(v.hat * 1.12));
        add(G.ball, chain(ht, S(0.98, 0.05, 0.94)), C.hat);
        add(G.rim, chain(ht, Rx(Math.PI / 2), S(0.97, 0.93, 1)), C.hat);
        add(G.ball, chain(ht, T(0, 0.18, -0.02), S(0.6, 0.42, 0.6)), C.hat);
        add(G.ring, chain(ht, T(0, 0.09, -0.02), Rx(Math.PI / 2), S(0.6, 0.6, 0.45)), C.hatBand);
        add(G.feather, chain(ht, T(0.5, 0.22, -0.12), Rz(-0.55), Rx(-0.25), S(0.07, 0.26, 0.03)), C.tail, 10);
      }
      if (v.leaf > 0.02) add(G.feather, chain(H, T(0.22, 0.75, 0.02), Rz(-0.6), Rx(0.3), S(0.19 * v.leaf, 0.3 * v.leaf, 0.05 * v.leaf)), C.leaf, 10);
      if (v.bino > 0.02) { // 望遠鏡：舉在眼前（嘴的上方）、接目罩、鏡片；背繩掛在脖子上
        var bn = chain(H, T(0, 0.12, 0.74), S(v.bino));
        for (s = -1; s <= 1; s += 2) {
          add(G.can, chain(bn, T(s * 0.2, 0, 0.18), Rx(Math.PI / 2), S(0.11, 0.17, 0.11)), C.grip);
          add(G.can, chain(bn, T(s * 0.2, 0, -0.02), Rx(Math.PI / 2), S(0.085, 0.05, 0.085)), C.camDark);
          add(G.ring, chain(bn, T(s * 0.2, 0, 0.35), S(0.11, 0.11, 0.3)), C.metal);
          add(G.ball, chain(bn, T(s * 0.2, 0, 0.35), S(0.1, 0.1, 0.015)), C.lens, 5);
        }
        add(G.can, chain(bn, T(0, 0, 0.16), Rz(Math.PI / 2), S(0.05, 0.16, 0.05)), C.grip);
        add(G.hoop, chain(R, T(0, 0.3, 0.6), Rz(Math.PI), S(0.3, 0.32, 0.5)), C.strap);
      }
      if (v.mic > 0.02) { // 麥克風：毛茸茸的防風罩、握把與錄音燈
        var mc = chain(hands[1], Rz(-0.35), Rx(-0.6), S(v.mic * 0.9));
        add(G.can, chain(mc, T(0, 0.12, 0), S(0.045, 0.22, 0.045)), C.grip);
        for (i = 0; i < 2; i++) add(G.ring, chain(mc, T(0, 0.02 + i * 0.08, 0), Rx(Math.PI / 2), S(0.05, 0.05, 0.12)), C.metal);
        add(G.small, chain(mc, T(0, 0.26, 0.044), S(0.016)), C.rec, 4, true);
        add(G.fluff, chain(mc, T(0, 0.47, 0), S(0.18)), C.fluff);
      }
      if (v.mag > 0.02) { // 放大鏡：銅框、玻璃與反光、木柄
        var mg = chain(hands[1], Rz(-0.2), Rx(-0.5), S(v.mag * 0.9));
        add(G.can, chain(mg, T(0, 0.08, 0), S(0.045, 0.15, 0.045)), C.wood);
        add(G.ring, chain(mg, T(0, 0.24, 0), Rx(Math.PI / 2), S(0.05, 0.05, 0.15)), C.brass);
        add(G.ring, chain(mg, T(0, 0.48, 0), S(0.25)), C.brass);
        add(G.ball, chain(mg, T(0, 0.48, 0), S(0.24, 0.24, 0.015)), C.lens, 5);
        add(G.feather, chain(mg, T(-0.08, 0.55, 0.02), Rz(0.7), S(0.025, 0.08, 0.005)), C.hl, 4, true);
      }
      if (v.book > 0.02) { // 精裝書：封面、書頁、緞帶書籤；page 從右頁翻到左頁
        var bo = chain(R, T(0, -0.16, 0.8), Rx(-0.3), S(v.book * 0.85));
        for (s = -1; s <= 1; s += 2) {
          var half = chain(bo, Ry(s * -0.3), T(s * 0.3, 0, 0));
          add(G.slab, chain(half, T(s * 0.012, 0, -0.035), S(0.32, 0.41, 0.016)), C.cover);
          add(G.slab, chain(half, S(0.29, 0.38, 0.03)), C.hl, 8);
        }
        add(G.slab, chain(bo, T(0.02, -0.46, 0.02), S(0.025, 0.12, 0.006)), C.ribbon);
        if (v.page > 0.02 && v.page < 0.98) add(G.slab, chain(bo, Ry(-0.3 + v.page * (Math.PI + 0.6)), T(0.3, 0, 0.02), S(0.29, 0.38, 0.01)), C.hl, 8);
      }
      if (v.map > 0.02) { // 三折地圖：河、綠地與一根紅色圖釘
        var mp = chain(R, T(0, -0.14, 0.84), Rx(-0.18), S(v.map * 0.88));
        for (i = -1; i <= 1; i++) add(G.slab, chain(mp, T(i * 0.4, 0, i === 0 ? 0.04 : 0), Ry(-i * 0.2), S(0.2, 0.34, 0.01)), C.hl, 7, false, i * 2 / 3);
        add(G.ball, chain(mp, T(0.42, 0.18, 0.12), S(0.055)), C.ribbon);
        add(G.can, chain(mp, T(0.42, 0.18, 0.06), Rx(Math.PI / 2), S(0.012, 0.06, 0.012)), C.metal);
      }
      if (v.cam > 0.02) { // 相機：機身、鏡頭、快門鈕與閃光燈；舉在嘴下面，從相機上方探頭
        var cm = chain(R, T(0, 0.3, 0.92), S(v.cam * 0.9));
        add(G.slab, chain(cm, S(0.3, 0.19, 0.1)), C.cam);
        add(G.can, chain(cm, T(0.02, -0.01, 0.13), Rx(Math.PI / 2), S(0.11, 0.06, 0.11)), C.camDark);
        add(G.ball, chain(cm, T(0.02, -0.01, 0.2), S(0.08, 0.08, 0.015)), C.lens, 5);
        add(G.can, chain(cm, T(0.2, 0.21, 0), S(0.035, 0.025, 0.035)), C.rec);
        add(G.slab, chain(cm, T(-0.16, 0.13, 0.08), S(0.06, 0.035, 0.02)), C.hl, 4, true);
      }
      if (v.note > 0.02) { // 筆記本與鉛筆
        var nb = chain(R, T(-0.08, -0.18, 0.76), Rx(-0.95), Rz(0.15), S(v.note * 0.88));
        add(G.slab, chain(nb, S(0.24, 0.3, 0.02)), C.kraft);
        add(G.slab, chain(nb, T(0, 0, 0.022), S(0.22, 0.28, 0.008)), C.hl, 8);
        var pc = chain(hands[1], Rz(0.5), Rx(-0.3), S(v.note * 0.88));
        add(G.can, chain(pc, T(0, 0.12, 0), S(0.026, 0.17, 0.026)), C.pencil);
        add(G.beak, chain(pc, T(0, -0.08, 0), Rx(Math.PI / 2), S(0.026, 0.026, 0.06)), C.wood);
        add(G.can, chain(pc, T(0, 0.3, 0), S(0.027, 0.03, 0.027)), C.eraser);
      }
      if (v.laptop > 0.02) { // 筆電放在停點的邊上（世界座標，不跟著身體晃）：鍵盤、螢幕朝秧仔，背蓋朝外畫「≈」
        var lt = chain(T(0, v.edge, 1.0), S(v.laptop));
        add(G.slab, chain(lt, T(0, 0.03, 0), S(0.5, 0.03, 0.32)), C.laptop);
        add(G.slab, chain(lt, T(0, 0.062, -0.02), S(0.42, 0.006, 0.2)), C.keys, 0, true);
        var lid = chain(lt, T(0, 0.06, 0.3), Rx(-1.57 + 1.75 * v.lid));
        add(G.slab, chain(lid, T(0, 0.33, 0), S(0.5, 0.33, 0.022)), C.laptop, 6);
        add(G.slab, chain(lid, T(0, 0.33, -0.024), S(0.44, 0.28, 0.004)), C.screen, 0, true);
      }
      return { L: L, blush: v.blush };
    }
    function draw(it) {
      gl.uniformMatrix4fv(u.uM, false, it[1]);
      gl.uniformMatrix3fv(u.uNM, false, nrm(it[1]));
      gl.uniform3fv(u.uC, it[2]);
      gl.uniform1i(u.uMat, it[3]);
      gl.uniform1f(u.uK, it[5]);
      gl.bindVertexArray(it[0].vao);
      gl.drawElements(gl.TRIANGLES, it[0].n, gl.UNSIGNED_SHORT, 0);
    }
    function render() {
      var b = build();
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.useProgram(prog);
      gl.uniformMatrix4fv(u.uVP, false, VP);
      gl.uniform3fv(u.uEye, EYE);
      gl.uniform3fv(u.uLight, LIGHT);
      gl.uniform3fv(u.uLine, LINE);
      gl.uniform3fv(u.uRimC, RIMC);
      gl.uniform1f(u.uRim, rim);
      gl.uniform1f(u.uBlush, b.blush);
      gl.cullFace(gl.BACK); gl.uniform1f(u.uOut, 0); b.L.forEach(draw);
      gl.cullFace(gl.FRONT); gl.uniform1f(u.uOut, OUT); b.L.forEach(function (it) { if (!it[4]) draw(it); });
    }
    var raf = 0, last = 0, lost = false;
    function tick(now) {
      raf = 0;
      var dt = Math.min((now - last) / 1000, 0.05), n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, moving = false;
      last = now;
      Object.keys(P).forEach(function (k) {
        var p = P[k];
        for (var i = 0; i < n; i++) { p.v += (p.k * (p.t - p.x) - p.c * p.v) * h; p.x += p.v * h; }
        if (Math.abs(p.t - p.x) > 1e-3 || Math.abs(p.v) > 1e-3) moving = true;
        else { p.x = p.t; p.v = 0; }
        off[k] = 0;
      });
      drivers = drivers.filter(function (d) { return d(now) !== false; });
      render();
      if (moving || drivers.length) raf = requestAnimationFrame(tick);
    }
    function wake() { if (!raf && !lost) { last = performance.now(); raf = requestAnimationFrame(tick); } }
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); lost = true; if (api.onlost) api.onlost(); });
    function project(x, y, z) {
      var m = VP, w = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) / 2 * size, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) / 2 * size];
    }
    var api = {
      REST: REST,
      off: off,
      to: function (k, t, kk, z) { var p = P[k], d = DEF[k] || [200, 0.55]; kk = kk || d[0]; z = z == null ? d[1] : z; p.t = t; p.k = kk; p.c = 2 * Math.sqrt(kk) * z; wake(); },
      set: function (k, x) { P[k].x = P[k].t = x; P[k].v = 0; wake(); }, // 立刻到位（不經過彈簧）
      get: function (k) { return P[k].x; },
      nudge: function (k, d) { P[k].x += d; P[k].t += d; }, // 平移一個週期（轉一圈後歸零不跳）
      drive: function (f) { drivers.push(f); wake(); },
      clear: function () { drivers = []; },
      rim: function (dark) { rim = dark ? 0.42 : 0.1; render(); },
      render: render,
      feet: project(0, FOOT, 0.05),
      head: project(0, 1.6, 0)[1], // 頭頂
      headC: project(0, 0.76, 0.2)[1], // 頭的中心
      headR: 0.8 * (project(0, FOOT, 0)[1] - project(0, FOOT + 1, 0)[1]),
      ppu: (project(0, FOOT, 0)[1] - project(0, FOOT + 2, 0)[1]) / 2, // 每單位幾個 CSS 像素
      lose: function () { var x = gl.getExtension('WEBGL_lose_context'); lost = true; if (x) x.loseContext(); }
    };
    render();
    return api;
  }

  /* ---------- 台詞（同一類洗牌輪流：不連續重複，也猜不到下一句） ---------- */
  var SAY = {
    poke: ['欸～你有聽見嗎？', '我是秧仔！', '你好呀～', '你也喜歡聽河嗎？', '嘿嘿，被你發現了', '今天想去哪條河？', '河邊見！', '要不要一起去散步？', '我在幫河站崗', '你的手指好大喔', '戳我幹嘛啦～', '有什麼事嗎？', '我剛剛聽到青蛙在叫', '河水今天聽起來很開心', '偷偷告訴你，我很怕貓', '你今天聽河了嗎？', '我是河邊的小記者', '叫我秧仔就好', '一起守護河川吧！', '你看我的紅額頭～'],
    fact: ['我是白腹秧雞，臺灣低海拔的水邊都看得到我', '台語叫我「苦雞母」，因為我叫起來像「苦啊、苦啊」', '我走路時尾巴會一翹一翹，露出紅褐色的屁屁', '我的腳趾很長，可以走在水草上', '比起飛，我更喜歡用跑的', '小蟲、螺、小魚、草籽，我都吃', '被嚇到時，我會一溜煙鑽進草叢', '我的嘴巴根部紅紅的，仔細看看', '繁殖季的時候，我常常叫到半夜', '我是留鳥，一整年都住在臺灣喔'],
    startle: ['嚇我一跳！', '哇！', '誰？誰戳我？', '心臟差點跳出來', '嚇！'],
    spin: ['轉圈圈～', '我會轉喔！', '咻～'],
    giggle: ['嘿嘿嘿～', '好癢喔～', '呵呵，別鬧了', '咯咯咯～'],
    ask: ['？', '嗯？', '怎麼了嗎？', '要問我問題嗎？', '需要幫忙嗎？'],
    hello: ['嗨～', '哈囉！', '你好你好', '我在這裡！'],
    love: ['喜歡你～', '你人真好', '我們是好朋友了吧？', '嘿嘿，臉紅了'],
    nip: ['啄！', '啄啄！', '還以為是小蟲'],
    tail: ['看！紅褐色的尾巴', '尾巴一翹一翹～', '這是秧雞的招牌動作喔'],
    call: ['苦哇！苦哇！', '苦啊～苦啊～', '苦哇苦哇～'],
    grump: ['哼！', '不要一直戳啦', '厚～', '我要生氣囉', '羽毛都被你弄亂了', '討厭啦'],
    snub: ['哼，不理你', '我轉過去了喔', '……'],
    warn: ['再戳我就飛走了喔！', '最後一次警告！', '我真的會飛走喔', '再一下下我就走囉'],
    bye: ['我飛走了！', '掰掰！', '哼，我去河邊了', '不跟你玩了～'],
    back: ['我回來了～', '剛剛去河邊繞了一圈', '說好不要再戳喔', '外面風好大', '我原諒你了', '想我了嗎？', '剛剛看到一隻白鷺鷥'],
    gift: ['帶了一片葉子回來', '河邊撿的，送你'],
    peek: ['…可以回去了嗎？', '你還在生氣嗎？', '偷看一下…', '你還會戳我嗎？'],
    duck: ['嚇！', '被發現了', '再等一下下'],
    drag: ['放我下來！', '哇啊啊～', '好高喔！', '要去哪裡？', '我會怕啦', '腳碰不到地…'],
    land: ['呼…安全降落', '我會飛啦，只是不常飛', '再來一次！', '下次輕一點嘛', '著陸成功！'],
    trip: ['差點跌倒…', '沒事沒事', '腳滑了一下'],
    arrive: ['到了！', '咻～', '來囉！', '等等我～', '跑得好喘', '著陸！', '我先到了'],
    sing: ['苦哇～苦哇～', '啦啦～河在唱歌', '苦哇～', '嚕啦啦～'],
    pet: ['好舒服～', '嘿嘿～', '再摸一下下', '呼嚕嚕…', '羽毛被你摸得好順', '最喜歡你了'],
    drowsy: ['要睡著了…', '好舒服…呼…'],
    shy: ['別戳了啦～', '害羞…', '不要一直看我啦'],
    dizzy: ['頭好暈…', '天旋地轉～', '眼冒金星…', '我是誰？我在哪？'],
    wake: ['！', '我沒有睡著喔', '嚇我一跳', '剛剛夢到在河邊散步', '還以為天亮了', '再五分鐘…'],
    rouse: ['睡飽了～', '呼啊～', '剛剛睡了一下'],
    doze: ['咦？我剛剛睡著了嗎？', '沒有沒有，我醒著', '差點睡著…'],
    caught: ['抓到了！', '好吃～', '今天的點心！'],
    missed: ['跑掉了…', '下次一定抓到', '好快…'],
    turn: ['後面好像有聲音？', '是誰在叫我？'],
    laugh: ['哈哈，這段好好笑', '噗…'],
    wow: ['哇…', '原來是這樣！'],
    ponder: ['嗯…', '讓我想想', '這個問題好難'],
    scroll: ['哇～慢一點', '好晃…', '坐好坐好', '在找什麼呀？'],
    hover: ['要戳我嗎？', '嗯？', '…（盯）'],
    welcome: ['你回來了！', '歡迎回來～', '我一直在等你喔', '好久不見～'],
    sent: ['記下來了！', '謝謝你幫河留下這一刻', '十年後再來聽聽看！', '河聽到了！', '又多一個河的聲音了'],
    think: ['我查一下…', '讓我想想…', '翻翻資料…', '稍等一下喔'],
    busy: ['等等，我在查資料', '快好了，再等一下', '別吵，我在想'],
    muse: ['好想去河邊散步', '肚子有點餓…想吃小蟲', '今天的風有河的味道', '下雨的時候，河會唱得特別大聲', '不知道河的源頭長什麼樣子', '水裡的魚今天過得好嗎？', '有空帶我去筏子溪走走吧', '你聽，遠遠的有鳥在叫', '每條河的聲音都不一樣喔'],
    late: ['好晚了，早點休息喔', '夜裡的河，聲音特別清楚', '貓頭鷹醒來了嗎？'],
    read: ['我先不吵你，慢慢看～', '我在外面等你喔', '慢慢讀，我去河邊晃晃', '讀完再來找我玩'],
    tour: ['第一次來嗎？我帶你逛一圈！', '要不要我帶你逛一圈？一分鐘就好'],
    again: ['要再逛一圈嗎？', '忘記怎麼用了嗎？我帶你看'],
    later: ['好，想逛再戳我', '那我在這裡等你'],
    done: ['查好了！', '找到了～', '這樣有幫到你嗎？', '呼，資料翻完了'],
    safe: ['記得在岸上記錄，不要下水喔', '河邊濕滑，站穩再拍喔', '在岸上聽就好，不用靠近水邊'],
    aiwarn: ['我也可能說錯，重要的事記得查證喔', '我查到的不一定都對，重要的事再確認一下喔'],
    install: ['把我加到主畫面，下次打開更快！', '要不要把我放到主畫面？記錄更快喔'],
    pop: ['你是不是在這裡附近？', '這裡我認得！要記下今天的樣子嗎？', '今天的這一格，等你來記', '又回到這裡了！'],
    popPoke: ['快記下今天的樣子！', '聽聽看今天有誰在唱', '我在這裡等你'],
    feedback: ['用起來還順嗎？有什麼想跟我們說的嗎？', '哪裡卡卡的？告訴我，我轉告大家', '想要什麼新功能？跟我說說看'],
    fbLater: ['好，想到再跟我說', '沒問題，首頁最下面也能寫給我們'],
    fbThanks: ['收到了，謝謝你！我會轉告大家', '謝謝你的建議！'],
    fresh: ['是{t}！圖鑑裡還沒有牠', '{t}！第一次遇到耶', '哇，是{t}！新朋友'],
    collect: ['收進圖鑑：{t}！', '圖鑑多了{t}～', '{t}，收進圖鑑了！'],
    dexNew: ['上次之後多了 {t} 樣！', '又收了 {t} 樣，好厲害', '多了 {t} 樣新的喔'],
    dexMiss: ['{t}，去聽聽看？', '{t}喔，下次找找看', '{t}，我也還沒聽過'],
    dexEmpty: ['還空空的，去河邊聽聽看吧', '第一格等你來收', '按「聽」，一起去收第一種'],
    dexSome: ['你已經收了 {t} 樣了', '{t} 樣了！慢慢收', '清晨和夜晚的格子最難收喔'],
    dexPack: ['有 {t} 包還沒拆！', '{t} 包新的章，快拆開看看', '猜猜看，這 {t} 包是誰？'],
    dexSet: ['「{t}」集滿了！', '一整套「{t}」，收齊了！'],
    dexBadge: ['紀念章「{t}」！', '拿到「{t}」了，好厲害'],
    dexTeam: ['一起接力，把格子蓋滿！', '隊伍又多蓋了一格'],
    dexCoop: ['大家一起，把這條河聽完', '還沒有人錄過的那一格，等你'],
    dexNo: ['好，我請管理員再聽聽看', '收到，我請管理員再聽一次'],
    dexTour: ['第一次來嗎？我演給你看！', '第一次來？先看我演一遍！'],
    dexHow: ['想知道怎麼玩？按上面的「看看怎麼玩」', '上面那顆鈕，我演給你看怎麼玩'],
    dexGift: ['這包見面禮送你，拆開看看！', '秧仔送你一包見面禮～'],
    dexGoal: ['{t}！', '下一個目標：{t}'],
    dexLock: ['{t}的集章冊還在裝訂中，去河邊留聲音就能幫忙開張！', '{t}還沒開放集章冊，先在地圖看看，或去記錄留第一聲吧'],
    reveal: ['是誰呢？', '第一次見面！', '收進來了！'],
    noisy: ['車聲好多～這也會記下來，算進這條河有多吵', '想聽鳥叫的話，清晨六、七點來最熱鬧', '車聲也是紀錄喔！離橋遠一點、靠近水，聲音會不一樣'],
    streamNoisy: ['水聲好大～急流最容易蓋過鳥跟蛙，退幾步到岸邊再聽看看', '嘩啦啦的水聲好響！稍微離開急流再聽，鳥蛙叫聲會更清楚喔'],
    iosInstall: ['點分享，再選「加入主畫面」\n就能把我放到主畫面喔'],
    chase: ['等等我～', '跟上了！', '要去下面嗎？', '我也要看'],
    wander: ['去那邊看看', '換個地方站', '那裡好像比較好玩', '散步一下～'],
    balance: ['站不太穩…', '哇，好窄', '平衡、平衡…'],
    peer: ['下面有什麼？', '嗯…我看看', '咦？'],
    mumble: ['「{t}」…', '這裡寫著「{t}」', '「{t}」，我記住了', '「{t}」是什麼呀？'],
    faq: ['原來是這樣！', '我也想知道這題', '嗯嗯，學到了', '這題我會了'],
    filter: ['換一個看看', '這樣看比較清楚', '喔，換了', '來看看這個'],
    snapPhoto: ['拍得真好！', '這張我喜歡', '河看起來好美', '記下這一刻了'],
    tagged: ['{t}！記下來了', '是{t}啊', '{t}，好'],
    peekhide: ['看不到我～', '我躲起來了', '嘿嘿，找不到我'],
    bow: ['請多指教', '你好～', '歡迎光臨'],
    stare: ['……（盯）', '你在看我嗎？', '……'],
    tumble: ['哇啊！', '站不穩了！', '掉下去了～'],
    perch: ['這裡視野不錯', '站這裡好嗎？', '換個地方站站'],
    catch: ['接住了！', '好險～謝謝你接住我', '呼，被你抓到了', '再丟一次！'],
    shaken: ['別搖了～', '頭好暈…', '哇啊啊啊～', '世界在轉…'],
    bump: ['哇，地震！', '咚！腳底麻麻的', '嚇我一跳', '誰在敲我站的地方？'],
    quake: ['地震！？', '哇啊～在搖！', '站不穩了…', '你在搖手機對不對！'],
    tickle: ['好癢好癢～', '哈哈哈，不要搔我', '咯咯咯～停下來啦'],
    cursor: ['這個箭頭可以吃嗎？', '是小蟲嗎？', '啄！', '別在我頭上晃啦'],
    forgive: ['好啦…原諒你', '哼，看在你摸我的份上', '…好吧，不生氣了'],
    readBack: ['讀完了嗎？好看嗎？', '回來啦～這篇怎麼樣？', '我在外面等你好久了', '下次讀給我聽'],
    lightsOff: ['關燈囉～', '天黑了…要睡了嗎？', '夜裡的河，我也看得到喔'],
    lightsOn: ['哇，好亮！', '天亮了～', '眼睛要適應一下'],
    off: ['那我先去河邊了，想我再叫我', '掰掰～想我就到外觀叫我', '我去休息一下囉'],
    reon: ['我回來了！', '又見面了～', '想我了嗎？'],
    named: ['叫我嗎？', '有！', '我在這裡～', '嘿嘿，在說我嗎？'],
    bottom: ['到底了～', '沒有了喔', '全部看完了！'],
    sit: ['坐一下～', '腳晃晃～', '休息一下', '這裡坐起來剛好']
  };
  var TOOL = { species: 'bino', search: 'mag', detail: 'mag', look: 'cam', place: 'map', river: 'map', locate: 'map', reports: 'note', my_reports: 'note', stats: 'note', draft_report: 'note', wiki: 'book', sources: 'book' }; // 問問河正在用的工具 → 秧仔手上拿的東西（其他是筆電）
  var TOOLSAY = { bino: ['用望遠鏡找找', '我看看是誰…'], mag: ['找找看…', '放大來看'], map: ['看一下地圖', '在這附近…'], note: ['翻翻紀錄', '記一下…'], book: ['翻一下資料', '查查書'], cam: ['看一下畫面'], laptop: ['查資料中…', '數字來了'] };
  var GREET = [[5, ['夜深了，河也在休息', '這麼晚還沒睡呀？']], [10, ['早安！河邊的鳥醒了喔', '早安～今天也一起聽河吧']], [14, ['午安～要不要聽一下河？', '吃飽了嗎？我吃了小蟲']],
    [18, ['下午好！河還在唱歌喔', '午後的河，聽起來懶洋洋的']], [24, ['晚上好，聽聽夜裡的河吧', '睡前，聽一下河吧']]];
  var SEASON = [['天氣變冷了，要穿暖一點喔', '冬天有好多候鳥來河邊過冬', '好冷，羽毛都蓬起來了'], ['春天了，河邊好熱鬧', '青蛙開始唱歌了', '新的嫩芽長出來了'],
    ['好熱…想去河裡泡泡腳', '午後雷陣雨要小心喔', '蟬好吵喔'], ['秋天的風好舒服', '候鳥快要來了', '芒花開了']];
  var bags = {}, lastLine = {};
  function pick(kind, list) {
    list = list || SAY[kind];
    var b = bags[kind], i, j, t;
    if (!b || !b.length || b.src !== list) {
      b = list.slice();
      for (i = b.length - 1; i > 0; i--) { j = Math.floor(Math.random() * (i + 1)); t = b[i]; b[i] = b[j]; b[j] = t; }
      if (b.length > 1 && b[b.length - 1] === lastLine[kind]) { t = b[0]; b[0] = b[b.length - 1]; b[b.length - 1] = t; }
      b.src = list;
      bags[kind] = b;
    }
    return (lastLine[kind] = b.pop());
  }
  function greet() { var h = new Date().getHours(); for (var i = 0; i < GREET.length; i++) if (h < GREET[i][0]) return pick('greet' + i, GREET[i][1]); }
  function night() { var h = new Date().getHours(); return h >= 18 || h < 5; }
  function chatter() { // 久沒動時的自言自語：這個停點的、季節的、深夜的、隨便想想的
    var r = Math.random(), h = new Date().getHours(), q = Math.floor(((new Date().getMonth() + 1) % 12) / 3);
    if (r < 0.5 && stop.talk) return pick('talk-' + stop.name, stop.talk);
    if (r < 0.62 && (h >= 22 || h < 5)) return pick('late');
    if (r < 0.78) return pick('season' + q, SEASON[q]);
    return pick('muse');
  }
  function wpick(bag, avoid) { // 依權重抽一個，盡量不和上一次一樣
    var all = Object.keys(bag).filter(function (n) { return bag[n] > 0; }), names = all.length > 1 ? all.filter(function (n) { return n !== avoid; }) : all, sum = 0, r, i;
    names.forEach(function (n) { sum += bag[n]; });
    r = Math.random() * sum;
    for (i = 0; i < names.length; i++) { r -= bag[names[i]]; if (r <= 0) return names[i]; }
    return names[names.length - 1];
  }

  /* ---------- 叫聲：WebAudio 現場合成，沒有音檔 ----------
   * 只在使用者碰牠（點、摸、抓）之後 20 秒內出聲；聆聽時一律安靜（會錄進去）。叫完 2.5 秒停下音訊執行緒省電。 */
  var AC = null, acT = 0, touched = 0;
  function mute(p) { if (p && p.catch) p.catch(function () {}); }
  function touch() { // 在使用者的手勢裡叫：瀏覽器只讓手勢開聲音
    touched = Date.now();
    if (!AC) { var A = window.AudioContext || window.webkitAudioContext; if (A) try { AC = new A(); } catch (_) { AC = null; } }
    if (AC && AC.state === 'suspended') mute(AC.resume());
  }
  function tone(t, d, f0, f1, o) { // 一個音：頻率滑動（m 是中途的頻率）、短起音、撐一下再指數衰減；w 波形、bp 帶通（鼻音）、am 振幅調變（沙啞）
    var osc = AC.createOscillator(), g = AC.createGain(), out = g, v = (o.v || 0.1) * 1.8;
    osc.type = o.w || 'sine';
    osc.frequency.setValueAtTime(f0, t);
    if (o.m) osc.frequency.exponentialRampToValueAtTime(o.m, t + d * 0.45);
    osc.frequency.exponentialRampToValueAtTime(f1, t + d);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + Math.min(0.015, d * 0.25));
    g.gain.setValueAtTime(v, t + d * 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    osc.connect(g);
    if (o.bp) { var bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = o.bp; bp.Q.value = 2.5; out.connect(bp); out = bp; }
    if (o.am) {
      var lfo = AC.createOscillator(), dep = AC.createGain(), am = AC.createGain();
      lfo.frequency.value = o.am; dep.gain.value = 0.5; am.gain.value = 0.5;
      lfo.connect(dep); dep.connect(am.gain); out.connect(am); out = am;
      lfo.start(t); lfo.stop(t + d + 0.05);
    }
    out.connect(AC.destination);
    osc.start(t); osc.stop(t + d + 0.05);
  }
  var CALL = { // p：音高（每次隨機 ±10%）
    chirp: function (t, p) { tone(t, 0.08, 2600 * p, 4300 * p, {}); },
    tweet: function (t, p) { for (var i = 0, n = Math.random() < 0.5 ? 2 : 3; i < n; i++) tone(t + i * 0.11, 0.07, (i % 2 ? 3500 : 2900) * p, (i % 2 ? 2700 : 4200) * p, {}); },
    trill: function (t, p) { tone(t, 0.36, 3700 * p, 3100 * p, { am: 26, v: 0.09 }); },
    squeak: function (t, p) { tone(t, 0.15, 4300 * p, 2300 * p, { w: 'triangle', v: 0.11 }); },
    peep: function (t, p) { tone(t, 0.16, 1800 * p, 2000 * p, { m: 2400 * p, w: 'triangle', v: 0.08 }); tone(t + 0.2, 0.14, 1900 * p, 2200 * p, { m: 2500 * p, w: 'triangle', v: 0.06 }); },
    ask: function (t, p) { tone(t, 0.24, 1500 * p, 2900 * p, { v: 0.09 }); },
    kwak: function (t, p, n) { // 白腹秧雞的「苦哇」：短的「苦」接拉長的「哇」，鼻音、沙啞
      for (var i = 0; i < (n || 2); i++) {
        var s = t + i * 0.44;
        tone(s, 0.1, 560 * p, 640 * p, { w: 'sawtooth', bp: 1300, am: 55, v: 0.3 });
        tone(s + 0.13, 0.24, 680 * p, 560 * p, { m: 860 * p, w: 'sawtooth', bp: 1500, am: 70, v: 0.34 });
      }
    },
    warble: function (t, p) { tone(t, 0.55, 2600 * p, 1300 * p, { am: 11, v: 0.08 }); },
    coo: function (t, p) { tone(t, 0.32, 950 * p, 780 * p, { w: 'triangle', am: 9, v: 0.07 }); }
  };
  function call(kind, n) {
    if (!AC || Date.now() - touched > 20000 || mode === 'listen' || document.hidden) return;
    if (AC.state !== 'running') mute(AC.resume());
    try { CALL[kind](AC.currentTime + 0.03, 0.9 + Math.random() * 0.2, n); } catch (_) {}
    clearTimeout(acT);
    acT = setTimeout(function () { if (AC.state === 'running') mute(AC.suspend()); }, 2500);
  }

  /* ---------- 停點 ----------
   * style：ledge 從停點後面探頭（sink 沉下去幾 px）、stand 站著。spots：這個畫面可以停的幾個地方（蓋過停點本身的欄位），
   * 每次隨機挑一個「頭不會被頂列蓋住、也在畫面裡」的（桌機首頁的問問河輸入列緊貼頂列，就改站在別處）；靠邊的面向畫面中間。
   * 沒有 spots 的用固定的 fx 與 face。gear 是在那裡戴的配件；hi 是那一場第一次到的招呼（每個分頁一次，greet 依時段）；
   * idle 是待機動作的權重；talk 是久沒動時的自言自語。 */
  function host(sel, k) { return { sel: sel, style: 'stand', fx: 0.5, fy: 1, dy: -2, face: -0.45, scale: k || 1.15, say: '.yz-line' }; } // 秧仔的舞台（.yz-host，問問河的歡迎區）：話說在旁邊的對話框
  function title(sel) { var n = document.querySelector(sel), t = n && n.textContent.trim().replace(/\s+/g, ' '); return !t ? '' : t.length > 16 ? t.slice(0, 15) + '…' : t; }
  function textOf(n) { // 站的地方的標題（唸出來用）：標題、題目、粗體；只有數字的不算
    var h = n.matches('h1, h2, h3, h4, summary') ? n : n.querySelector('h1, h2, h3, h4, summary, strong, b'), t = h && h.textContent.trim().replace(/\s+/g, ' ');
    return !t || /^[\d\s.,:/%+-]+$/.test(t) ? '' : t.length > 16 ? t.slice(0, 15) + '…' : t;
  }
  function roam(root, o) { return assign({ root: root, free: true }, o); } // 沒有固定停點的畫面：每次在看得到、不擋字的方塊上緣隨機挑一處（nook）
  var STOPS = {
    home: { sel: '#homeAsk', root: '#homeView', spots: [{ fx: 0.84 }, { fx: 0.64 }, { style: 'stand', fx: 0.93, scale: 0.88 }, { sel: '#storyHome .story-card', style: 'stand', fx: 0.5, scale: 1.2 }], style: 'ledge', hi: 'greet', idle: { sing: 2, wave: 1, leaf: 1, peekaboo: 1, snap: 2, bug: 1.5, dance: 1, sunbathe: 0.8 },
      talk: ['按「聽」，一起聽河唱歌吧', '拍一張給十年後的自己', '想問河什麼都可以喔', '今天的河，聲音不太一樣喔', '你今天聽到什麼聲音了？', '戳戳我，我會叫給你聽', '首頁下面有河川故事喔', '記得在岸上記錄，不要下水喔'] },
    report: { sel: '#g-wall', root: '#reportView', spots: [{ fx: 0.84 }, { fx: 0.55 }, { style: 'stand', fx: 0.8, scale: 1.2 }], style: 'ledge', gear: { phones: 1 }, hi: ['記得在岸上記錄，不要下水喔', '河邊濕滑，站穩再拍喔'], idle: { bob: 3, note: 2, dance: 1, doze: 1 }, // 第一次到記錄先提醒安全（原本首頁那行字）
      talk: ['按「聽」，我陪你一起聽', '一分鐘就好，聽聽看', '聽到的聲音，我會幫你認是誰在唱', '慢慢來，聲音不會跑掉', '附近安靜一點，會聽得更清楚', '拍一張照片也可以喔'] },
    story: { sel: '#storyPage .story-list > .story-card', root: '#storyView', gone: '#storyPage .story-hero', spots: [{ fx: 0.82, scale: 1.2 }, { fx: 0.6 }, { sel: '#storyPage .story-list > .story-card ~ .story-card', fx: 0.8, scale: 0.9 }], style: 'stand', gear: { book: 1 }, hi: ['一起讀河的故事吧', '今天讀哪一篇？'], idle: { page: 4, peek: 1, laugh: 1, wow: 1, doze: 1 },
      talk: ['這篇我讀好幾次了', '翻下一頁～', '故事裡有好多守著河的人', '這一段好感人…', '你最喜歡哪個故事？', '讀完記得去河邊看看'] },
    chat: { sel: '#chatCompose', root: '#chatView', pri: true, spots: [host('#chatHello .yz-stage', 1.3), { sel: '#chatCompose', fx: 0.86, face: -0.65, style: 'ledge', sink: 36 }],
      style: 'ledge', sink: 36, hi: ['有問題就問我吧！', '想問什麼？'], idle: { mag: 2, ponder: 1.5, bug: 0.8, wave: 0.8, sing: 0.6 },
      talk: ['水情、生態、找誰，都可以問', '問問看「附近有哪些鳥？」', '我也很好奇答案', '問什麼都可以，我陪你', '點上面的分類，我幫你問'] }, // 空白對話：站在歡迎區當主人，話寫進旁邊的對話框；對話開始：在輸入框後面只露出頭、只停右邊
    map: { sel: '#liveMap', root: '#mapView', fx: 0, fy: 1, dx: 46, dy: -80, z: 900, scale: 0.85, style: 'stand', face: 0.65, gear: { hat: 1, pack: 1 }, hi: ['出發探險囉！', '來看看大家記錄了什麼'],
      idle: { bino: 2, map: 2, walk: 2, peck: 2, shake: 1, drink: 1.5, bug: 1.2, hopabout: 1 },
      talk: ['地圖上每個點，都是大家留下的紀錄', '遠遠的那是…白鷺鷥嗎？', '點一下地圖，問問那一帶', '這一帶好多人記錄過', '探險要記得帶水喔', '要不要去沒有人記錄過的地方？'] }, // 站在「這一帶」的按鈕列上方，小一點不擋地圖；z 在地圖圖層之上、控制項之下
    faq: roam('#faqView', { gear: { book: 1 }, hi: ['有什麼不懂的嗎？', '大家常問的都在這裡'], idle: { page: 3, mag: 1, ponder: 1 },
      talk: ['找不到答案，就到問問河問我', '這裡寫了好多大家常問的事', '我也常常來這裡複習', '點一下題目就會打開'] }),
    data: roam('#dataView', { hi: ['這些都是開放資料喔', '好多資料！'], idle: { mag: 2, ponder: 1, note: 1 },
      talk: ['每份資料都有標出處', '想知道哪條河的水位？問我就好', '政府和民間的資料，我都查得到', '有些資料每幾分鐘就更新一次'] }),
    time: roam('#timeView', { hiText: function () { var t = title('#timePage h1'); return t && t !== '時光' && '「' + t + '」的時光，一起看看'; }, gear: { cam: 1 }, hi: ['同一個地方，不同的時間', '來看看河的變化'], idle: { snap: 2, note: 1, ponder: 1 },
      talk: ['回到同一個地方記錄，就接成一條時間軸', '十年後再來看看這裡', '河每天都長得不太一樣喔'] }),
    river: roam('#riverView', { hiText: function () { var t = title('#riverPage h1'); return t && pick('hi-river-n', ['這是' + t + '！', '一起認識' + t + '吧']); }, gear: { hat: 1 }, hi: ['這條河的名片！', '一起認識這條河'], idle: { bino: 2, map: 1.5, mag: 1 },
      talk: ['每條河都有自己的故事', '想知道現在的水位，問我就好', '這條河的鳥你聽過幾種？'] }),
    stats: roam('#statsView', { hi: ['好多數字！', '大家一起記錄的成果'], idle: { note: 2, ponder: 1, mag: 1 },
      talk: ['每一則紀錄都算在這裡', '聽到的物種越來越多了', '引擎聲少一點，河就聽得更清楚'] })
  };
  STOPS.mascot = roam('#mascotView', { hi: ['這頁在介紹我！', '想跟我玩嗎？照著試試看'], idle: { wave: 1.5, tailshow: 1, sing: 1 }, // 秧仔互動指南：讀到哪一招就可以拿牠試
    talk: ['試試看戳我一下', '長按我，我最喜歡被摸了', '抓起來丟丟看！', '我在空中的時候也接得住喔'] });
  STOPS.week = STOPS.stats;
  STOPS.collect = { sel: '.dx-perch', root: '#collectView', style: 'stand', fx: 0.5, fy: 0, face: -0.45, scale: 0.92, gear: { book: 1 }, hi: ['這是你的集章冊！', '一起沿著河蓋章吧'], idle: { page: 2, bino: 1.5, ponder: 1 }, // 圖鑑：站在河的路線圖上，拿著集章冊
    talk: ['聽到新的，就多一包可以拆', '黑色剪影是這條河有、你還沒遇到的', '同一個地方，換個季節就是新的章', '夜裡的河，有不一樣的聲音', '鉛筆章是「可能」，聽聽看是不是牠'] };
  var LISTEN = { sel: '.ls-stop', fx: 1, fy: 1, dx: 50, style: 'stand', face: -0.65, scale: 1.25, gear: { phones: 1, mic: 1 }, hi: ['在岸上聽就好，不用靠近水邊', '噓…在岸上一起聽'], idle: {} };
  Object.keys(STOPS).forEach(function (k) { STOPS[k].name = k; });
  LISTEN.name = 'listen';
  var POP = { sel: '.np-perch', fx: 1, fy: 0, dx: -52, style: 'stand', face: -0.55, idle: {}, name: 'pop' }; // 時光點的彈窗（time.js）：站在照片的下緣
  var REVEAL = { sel: '.dx-rv-perch', fx: 0.5, fy: 0, style: 'stand', face: 0.5, scale: 1.05, idle: {}, name: 'reveal' }; // 圖鑑的揭曉（dex-reveal.js）：站在卡片上緣
  var IDLE = { blink: 6, look: 2, tilt: 1, ruffle: 1, puff: 1, wiggle: 1, turn: 0.7, sneeze: 0.35, doze: 0.5 }, STAND = { flick: 2, preen: 1, stretch: 1, tailshow: 0.8, hopabout: 0.8 };
  var POKE = { jump: 3, startle: 1.5, spin: 1.2, flutter: 1.2, giggle: 1.2, ask: 1, tail: 1, wave: 1, nip: 1, love: 0.8, fact: 1.5, call: 1.5, peekhide: 1, bow: 0.8, stare: 0.8 }, GRUMP = { huff: 2, snub: 1.5, stomp: 1.5, nip: 1 };
  var WAYS = { arc: 3, hops: 2.5, run: 2, fly: 2, glide: 1.5, flip: 1 };

  /* ---------- 頁面：狀態 ----------
   * mode：idle、listen（聆聽對話框裡）、pop（時光點的彈窗裡）、reveal（圖鑑揭曉的卡片上）、think（問問河回答中）、sleep、pet（長按）、drag（被抓著或正在掉）、away（被戳到飛走）、peek（回來前在畫面邊偷看） */
  var Y = null, el = null, hitEl = null, bubble = null, ro = null, view = '', stop = null, anchor = null, from = null, next = null;
  var watched = null, waiting = null, chk = 0, dlgNow = null, mo = new MutationObserver(function () { soon(); });
  var mode = 'idle', busy = 0, anim = null, timers = [], lastAct = 0, sayT = 0, sayLift = 0, sayFace = null, lookT = 0, pokes = [], ana = null, lvl = 0, buf = null;
  var rise = 0, petting = false, drowsy = false, petT = 0, skipT = 0, pressT = 0, zT = 0, noteT = 0, heartT = 0, mx = 0, my = 0, mt = 0, hold = null, D = null;
  var lastWay = '', lastIdle = '', lastPoke = '', irk = 0, irkT = 0, warnT = 0, holdT = 0, talkT = 0, napAt = 0, sleptAt = 0, hidAt = 0, whoaT = 0, hoverT = 0;
  var boxEl = null, gear = '', toolT = 0, offerCb = null, inst = null, scrollT = 0, movedT = 0, reactT = 0;
  var gen = 0, readT = 0, bumpT = 0, chimeH = -1, typeT = 0, typed = 0, bottomT = 0, dwellT = 0, dwellAt = 0, rubX = 0, rubD = 0, rubs = [], shakes = [], shakeT = 0;

  function off() { try { return localStorage.getItem(KEY) === 'off'; } catch (_) { return false; } }
  function sink(s) { return s.style === 'ledge' ? s.sink || SINK : 0; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function sign() { return Math.random() < 0.5 ? -1 : 1; }
  function nap() { var h = new Date().getHours(); return (45000 + Math.random() * 45000) * (h >= 22 || h < 5 ? 0.6 : 1); } // 多久沒動會睡著（深夜比較容易睏）
  function later(ms, f) { var t = setTimeout(function () { timers = timers.filter(function (x) { return x !== t; }); f(); }, ms); timers.push(t); }
  function cancel() {
    timers.forEach(clearTimeout); timers = []; busy = 0;
    if (D) { cancelAnimationFrame(D.raf); D = null; skipT = 0; unhold(); el.style.rotate = ''; el.classList.remove('is-held'); } // 被抓著時被打斷（開始聆聽、關掉）
    if (Y) Y.clear();
    if (anim) { anim.cancel(); anim = null; }
  }
  function pose(o) { Object.keys(o).forEach(function (k) { Y.to(k, o[k]); }); }
  function assign() { var o = {}; for (var i = 0; i < arguments.length; i++) { var a = arguments[i] || {}; Object.keys(a).forEach(function (k) { o[k] = a[k]; }); } return o; }
  function edgeY(px) { return FOOT + px / Y.ppu; } // 停點的邊在鳥的座標裡的高度
  function ledge(e) { return Math.acos(clamp((0.2 - e) / 1.0, -1, 1)); } // 翅膀往前轉多少，翼尖剛好搭在邊上
  function base() { // 這個停點、這個狀態該有的樣子；動作做完都回到這裡
    var s = stop || {}, b = assign(Y.REST, s.gear);
    b.yaw = s.face || 0; // 側身朝畫面中間，嘴朝側邊
    b.hr = -b.yaw * 0.15; // 頭稍微歪向你
    if (s.style === 'ledge') { b.edge = edgeY(sink(s) - rise); b.wfL = b.wfR = ledge(b.edge); b.wingL = b.wingR = -0.55; b.wtL = b.wtR = 0.7; }
    if (b.book) { b.wfL = b.wfR = 1.3; b.wingL = b.wingR = -0.6; b.wtL = b.wtR = 0.3; b.hp = 0.25; }
    if (mode === 'listen') { b.calm = 0.9; b.hp = 0.06; b.wfR = 1.8; b.wingR = 0.15; b.wtR = 0.9; }
    else if (mode === 'think' && s === STOPS.chat && s.style === 'ledge') assign2(b, gear === 'laptop' ? { laptop: 1, lid: 1, wfL: ledge(b.edge + 0.12), wfR: ledge(b.edge + 0.12), wingL: -0.5, wingR: -0.5, wtL: 0.5, wtR: 0.5, hp: 0.2 } : HOLD[gear]);
    else if (mode === 'think') { b.hr = 0.25; b.hp = -0.12; b.wfR = 1.85; b.wingR = -0.75; b.wtR = 1.2; } // 翅膀托著下巴
    else if (mode === 'sleep') { b.calm = 1; b.hp = 0.2; b.hr = 0.15; b.squash = 0.9; b.hy = (b.yaw < 0 ? 1 : -1) * 2.1; b.wingL = b.wingR = -0.2; b.wtL = b.wtR = 1.3; b.wfL = b.wfR = -0.3; } // 鳥的睡姿：頭轉到背上，把嘴埋進羽毛
    else if (mode === 'pet') { b.happy = 1; b.blush = 1; b.hp = -0.05; }
    return b;
  }
  function assign2(b, o) { Object.keys(o || {}).forEach(function (k) { b[k] = o[k]; }); }
  var HOLD = { // 回答中拿著的東西（在輸入框後面探出身）
    mag: { mag: 1, wfR: 2.1, wingR: -0.15, wtR: 1.0, hp: 0.12, wide: 1.15 },
    bino: { bino: 1, wfL: 2.0, wfR: 2.0, wingL: -0.45, wingR: -0.45, wtL: 0.9, wtR: 0.9, hp: -0.08 },
    map: { map: 1, wfL: 1.25, wfR: 1.25, wingL: -0.5, wingR: -0.5, wtL: 0.3, wtR: 0.3, hp: 0.28 },
    note: { note: 1, wfL: 1.35, wingL: -0.55, wtL: 0.8, wfR: 1.55, wingR: -0.35, wtR: 0.9, hp: 0.35 },
    book: { book: 1, wfL: 1.3, wfR: 1.3, wingL: -0.6, wingR: -0.6, wtL: 0.3, wtR: 0.3, hp: 0.25 },
    cam: { cam: 1, wfL: 1.6, wfR: 1.6, wingL: -0.7, wingR: -0.7, wtL: 0.9, wtR: 0.9, hp: 0.05 }
  };
  function settle() { // 回到基準姿勢；轉過圈的話挑最近的那一圈回去，不倒轉
    var b = base(), n = Math.round((Y.get('yaw') - b.yaw) / (2 * Math.PI));
    if (n) Y.nudge('yaw', -n * 2 * Math.PI);
    pose(b);
  }
  function dark() { return mode === 'listen' || root.getAttribute('data-theme') === 'dark'; } // 聆聽的畫面一律是深色
  function wobble(k, amp, hz, secs, up) { // 在目標上疊一段擺動（up：只往正的方向）
    var t0 = performance.now();
    Y.drive(function (now) { var t = (now - t0) / 1000, s = Math.sin(t * hz * 2 * Math.PI); if (t > secs) return false; Y.off[k] += amp * (up ? Math.max(0, s) : s); });
  }
  function flap(ms, amp, hz) {
    var end = performance.now() + ms;
    Y.drive(function (now) { if (now > end) return false; var s = 0.5 + 0.5 * Math.sin(now / 1000 * hz * 2 * Math.PI); Y.off.wingL += amp * s; Y.off.wingR += amp * s; });
  }
  function run(ms, start) { busy++; start(); later(ms, function () { busy = Math.max(0, busy - 1); settle(); }); }
  function shown() { var r = el && !el.hidden && el.isConnected ? el.getBoundingClientRect() : null; return r && r.width && r.bottom > 0 && r.top < innerHeight ? r : null; }
  function fly() { return el.classList.contains('is-fly'); }
  function scale() { return (!fly() && stop && stop.scale) || 1; }
  function pos() { return fly() ? [parseFloat(el.style.left) || 0, parseFloat(el.style.top) || 0] : [el.offsetLeft, el.offsetTop]; } // 在定位基準裡的位置（固定層就是視窗）
  function headAt() { var k = scale(), p = pos(); return [p[0] + Y.feet[0], p[1] + Y.feet[1] - (Y.feet[1] - Y.head) * k]; } // 頭頂
  function lift(x, y, both) { // 移到 body 的固定層（飛行、被抓起來、飛走、偷看）：不被容器裁切、蓋在內容上；both：泡泡也跟著
    document.body.appendChild(el);
    if (both) { document.body.appendChild(bubble); bubble.style.position = 'fixed'; }
    el.className = 'yz is-fly';
    el.style.zIndex = el.style.scale = el.style.translate = '';
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }

  function sayBox() { return stop && stop.say && !fly() && anchor && anchor.parentNode ? anchor.parentNode.querySelector(stop.say) : null; }
  function say(text, ms, up, face) { // 泡泡：側身時在嘴的那一側（像從嘴說出來），up 是跳多高就抬多高；face 指定朝向（偷看、被抓著）。停點旁邊有對話框（問問河的歡迎區）就說在那裡
    var box = sayBox();
    if (box) {
      hush();
      boxEl = box;
      box.textContent = text;
      box.classList.remove('is-new');
      box.offsetWidth;
      box.classList.add('is-new');
      if (ms) sayT = setTimeout(hush, ms + 1500);
      return;
    }
    bubble.textContent = text;
    bubble.className = 'yz-say';
    sayLift = up || 0;
    sayFace = face == null ? null : face;
    sayAt();
    bubble.offsetWidth; // 先套位置與方向，再播彈出
    bubble.classList.add('is-on');
    clearTimeout(sayT);
    if (ms) sayT = setTimeout(hush, ms);
  }
  function sayAt() { // 放泡泡：那一側放不下才放頭頂，靠邊往內移（被拖著走時每格重放）
    var f = sayFace != null ? sayFace : (stop && stop.face) || 0, side = f < -0.2 ? -1 : f > 0.2 ? 1 : 0, on = (bubble.classList.contains('is-on') ? ' is-on' : '') + (bubble.classList.contains('is-ask') ? ' is-ask' : '');
    var k = scale(), p = pos(), r = el.getBoundingClientRect(), cx = r.left + r.width / 2, gap = Y.headR * k + 4, hx = p[0] + Y.feet[0], fy = p[1] + Y.feet[1], w;
    bubble.className = 'yz-say' + (side < 0 ? ' is-l' : side > 0 ? ' is-r' : '') + on;
    w = bubble.offsetWidth;
    if (side && (side < 0 ? cx - gap - w < 8 : cx + gap + w > innerWidth - 8)) { side = 0; bubble.className = 'yz-say' + on; }
    if (side) {
      bubble.style.left = hx + side * gap + 'px';
      bubble.style.top = fy - (Y.feet[1] - Y.headC) * k - sayLift + 'px';
    } else {
      bubble.style.left = hx + Math.max(8 - (cx - w / 2), Math.min(0, innerWidth - 8 - (cx + w / 2))) + 'px';
      bubble.style.top = fy - (Y.feet[1] - Y.head) * k - 4 - sayLift + 'px';
    }
    var bar = document.querySelector('.appbar'), bb = (bar ? bar.getBoundingClientRect().bottom : 0) + 4, h = bubble.offsetHeight;
    var vt = r.top + (side ? Y.headC - h / 2 : Y.head - 4 - h) - sayLift; // 泡泡的上緣（大約）會被頂列蓋住：旁邊的往下挪，頭上的改放腳下
    if (vt >= bb) return;
    if (side) bubble.style.top = parseFloat(bubble.style.top) + bb - vt + 'px';
    else { bubble.classList.add('is-below'); bubble.style.top = fy + 6 + 'px'; }
  }
  function hush() {
    clearTimeout(sayT);
    if (bubble) bubble.classList.remove('is-on', 'is-ask');
    offerCb = null;
    if (boxEl) { boxEl.textContent = boxEl.getAttribute('data-say') || ''; boxEl.classList.remove('is-new', 'is-ask'); boxEl = null; } // 對話框換回原本的話
  }
  function offer(text, btns, cb, ms) { // 泡泡裡有按鈕（帶你逛一圈、加到主畫面、時光點）：btns [[字, 值]…]，按了 cb(值)；有專屬位置就放在那裡的對話框；ms 後沒回答就收起來
    var row = document.createElement('span'), box;
    row.className = 'yz-ask';
    btns.forEach(function (b) { var x = document.createElement('button'); x.type = 'button'; x.textContent = b[0]; x.setAttribute('data-pick', b[1]); row.appendChild(x); });
    say(text, 0, 0);
    box = boxEl || bubble;
    box.textContent = '';
    box.append(text, row);
    box.classList.add('is-ask');
    if (box === bubble) sayAt();
    offerCb = cb;
    clearTimeout(sayT);
    sayT = setTimeout(hush, ms || 12000);
  }
  function pickEv(e) { // 泡泡或對話框裡的按鈕
    var b = e.target.closest && e.target.closest('.yz-say [data-pick], .yz-line [data-pick]'), cb = offerCb;
    if (!b) return;
    e.stopPropagation();
    hush();
    touch();
    if (cb) cb(b.getAttribute('data-pick'));
  }
  function tourDue() { var v; try { v = localStorage.getItem('rivereye-tour'); } catch (_) { v = 'asked'; } return !v && window.RiverEyeGuide; }
  function tour(text) { // 要不要帶你逛一圈（新手教學的入口）
    try { localStorage.setItem('rivereye-tour', 'asked'); } catch (_) {}
    offer(text, [['好啊', '1'], ['下次吧', '0']], function (v) {
      if (v === '1' && window.RiverEyeGuide) { call('trill'); RiverEyeGuide.start(); } else say(pick('later'), 1600);
    });
  }
  var FB = 'rivereye-yz-fb'; // 送出了幾則、問過意見了沒
  var gained = null, cheerAt = 0; // 送出後收進圖鑑的那句（collect.js），排在「記下來了」之後
  function sayGain() { var t = gained; gained = null; if (!t || !heed()) return false; hush(); reactT = Date.now(); jump(t, 18); fx('spark', 6); call('trill'); return true; }
  function askInstall() { // 加到主畫面（原本畫面底部的安裝提示）：每一場最多問一次，說不用就不再問
    var no;
    try { no = localStorage.getItem('rivereye-install-no') === '1' || sessionStorage.getItem('rivereye-yz-inst'); } catch (_) { no = true; }
    if (!inst || no || mode !== 'idle' || !shown()) return false;
    try { sessionStorage.setItem('rivereye-yz-inst', '1'); } catch (_) {}
    var it = inst;
    offer(it.ios ? pick('iosInstall') : pick('install'), it.ios ? [['知道了', '0']] : [['安裝', '1'], ['不用', '0']], function (v) {
      if (v === '1' && it.go) { it.go(); return; }
      try { localStorage.setItem('rivereye-install-no', '1'); } catch (_) {}
      if (!it.ios) say(pick('later'), 1500);
    });
    return true;
  }
  function askFeedback() { // 送出第二則紀錄之後問一次要不要給建議（意見回饋，feedback.js）；問過就不再問
    var o;
    try { o = JSON.parse(localStorage.getItem(FB) || '{}') || {}; } catch (_) { return false; }
    if (o.asked || (o.n || 0) < 2 || !window.RiverEyeFeedback || mode !== 'idle' || !shown()) return false;
    o.asked = 1;
    try { localStorage.setItem(FB, JSON.stringify(o)); } catch (_) {}
    offer(pick('feedback'), [['好啊', '1'], ['下次吧', '0']], function (v) {
      if (v === '1') RiverEyeFeedback.open(); else say(pick('fbLater'), 1800);
    });
    return true;
  }
  function zOf(s) { return s.z || (s.style === 'ledge' ? 0 : 20); } // 站著的秧仔在內容之上（頂列 30、分頁列 40 之下），探頭的在停點後面
  function zUp() { return !fly() && stop && zOf(stop) ? zOf(stop) + 1 : ''; } // 泡泡與特效疊在秧仔上面（地圖上秧仔在圖層之上，它們也要）
  var GLYPH = { note: '♪', heart: '♥', z: 'z', spark: '✦' };
  var SVG = { bang: '<path d="M5 11 2 6m9 1V1m7 10 4-4"/>', feather: '<path d="M19 3C11 4 6 9 6 17l-2 4m2-4c5 0 10-4 12-10M9 12l5 1M8 15l4 1"/>' };
  function fx(kind, dx) { // 頭上的小特效：♪ ♥ z ✦、驚嘆線與飄下來的羽毛（一次性的 CSS 動畫，播完自己移除）
    if (reduce.matches || !shown() || fly()) return;
    var n = document.createElement('span'), h = headAt();
    n.className = 'yz-fx is-' + kind;
    n.style.zIndex = zUp();
    if (SVG[kind]) n.innerHTML = '<svg viewBox="0 0 24 24">' + SVG[kind] + '</svg>';
    else n.textContent = GLYPH[kind];
    n.style.left = h[0] + (dx == null ? 18 : dx) + 'px';
    n.style.top = h[1] + (kind === 'bang' ? 4 : kind === 'feather' ? 30 : 10) + 'px';
    n.addEventListener('animationend', function () { n.remove(); });
    el.parentNode.insertBefore(n, el);
  }
  function quiet() { clearInterval(zT); clearInterval(noteT); clearInterval(heartT); zT = noteT = heartT = 0; }

  /* ---------- 停點與換畫面 ---------- */
  // 放到停點：秧仔與泡泡插在停點元素前面（同一個容器），座標換算成容器的定位基準
  function attach(s, a) {
    var p = s.box || a.parentNode, fresh = anchor !== a || el.parentNode !== p;
    if (s.box) { if (el.parentNode !== p || el.nextSibling !== bubble) { p.appendChild(el); p.appendChild(bubble); } } // 臨時的落腳處：放在會跟著捲動的那一層
    else if (el.parentNode !== p || el.nextSibling !== bubble) { p.insertBefore(el, a); p.insertBefore(bubble, a); }
    if (fresh) movedT = Date.now();
    a.classList.add('has-yz'); // 3D 的秧仔到了：停點上 2D 的秧仔（問問河的歡迎區）淡掉
    bubble.style.position = '';
    el.className = 'yz' + (s.style === 'ledge' ? ' is-back' : '');
    el.style.zIndex = zOf(s) || '';
    bubble.style.zIndex = zOf(s) ? zOf(s) + 1 : '';
    el.style.scale = s.scale || '';
    el.style.rotate = '';
    el.style.transformOrigin = Y.feet[0] + 'px ' + Y.feet[1] + 'px';
    if (s.style === 'ledge' && !a.classList.contains('yz-front')) {
      if (getComputedStyle(a).position === 'static') a.classList.add('yz-rel');
      a.classList.add('yz-front');
    }
    if (anchor !== a) { if (ro) { ro.disconnect(); ro.observe(a); ro.observe(p); ro.observe(document.body); } anchor = a; }
    stop = s;
    watch(s);
    place(s, a);
    if (fresh) { // 祖先在播 transform 動畫（換頁滑入、依序浮上）時會暫時成為定位基準：等它播完再對齊一次
      if (document.getAnimations) document.getAnimations().forEach(function (x) { var t = x.effect && x.effect.target; if (t && t !== el && t.contains && t.contains(el)) x.finished.then(soon, soon); });
      setTimeout(soon, 1200);
    }
  }
  function place(s, a) { // 依停點現在的位置、秧仔現在的定位基準算座標（版面一動就重算）
    var r = a.getBoundingClientRect(), op = el.offsetParent, o = [0, 0];
    if (op === document.body && getComputedStyle(op).position === 'static') o = [-scrollX, -scrollY];
    else if (op) { var q = op.getBoundingClientRect(); o = [q.left + op.clientLeft - op.scrollLeft, q.top + op.clientTop - op.scrollTop]; }
    el.style.left = Math.round(r.left + r.width * s.fx + (s.dx || 0) - Y.feet[0] - o[0]) + 'px';
    el.style.top = Math.round(r.top + r.height * (s.fy || 0) + (s.dy || 0) - Y.feet[1] + sink(s) - o[1]) + 'px';
  }
  function grow(s) { if (s.scale && Math.abs(s.scale - 1) > 0.02 && !reduce.matches) el.animate([{ scale: '1' }, { scale: String(s.scale) }], { duration: 300, easing: 'cubic-bezier(.2,.8,.3,1.25)' }); } // 落地時長大或縮小到這裡的大小（飛的時候是原本大小）
  function find(sel, scope) { var a = sel && (scope || document).querySelector(sel); return a && a.offsetWidth && a.getClientRects().length ? a : null; }
  function anchorOf(s) { return s.node ? (s.node.isConnected && s.node.offsetWidth ? s.node : null) : find(s.sel, rootOf(s)); }
  function rootOf(s) { return s === LISTEN || s === POP || s === REVEAL ? dlgNow : document.querySelector(s.root); } // 停點所在的畫面（不會被重畫的那一層）
  function watch(s) { // 看著整個畫面：停點被重畫（故事清單）、晚一點才畫出來（問問河的輸入框）時都會知道
    var r = rootOf(s);
    if (r === watched) return;
    mo.disconnect();
    watched = r;
    if (r) mo.observe(r, { childList: true, subtree: true });
  }
  function soon() { if (!chk && Y) chk = requestAnimationFrame(ensure); }
  function ensure() { // 重新找停點、放回去：停點被換掉、秧仔被一起刪掉、還沒畫好、定位基準變了
    chk = 0;
    if (!Y || !stop || fly() || mode === 'away' || mode === 'drag' || mode === 'peek') return;
    if (stop.free) { if (waiting) { var t = nook(); if (t) { waiting = null; hop(t[0], t[1], null); } } return; } // 畫面的內容畫好了：找地方站
    var a = anchor && anchor.isConnected && anchor.offsetWidth ? anchor : anchorOf(stop), f;
    if (!a && stop.temp) { home(null); return; } // 臨時站的地方不見了：回這個畫面的停點
    if (!a && stop.spots && (a = spot(stop)) && !waiting) { f = from; from = null; hop(stop, a, f); return; } // 換到同一畫面的另一處（開始對話：從歡迎區跳到輸入框）
    if (!a) {
      if (stop.gone && !waiting && find(stop.gone, rootOf(stop))) { f = from; from = null; reading(f); return; } // 開始讀文章：揮手離場
      el.hidden = true; hush(); return;
    }
    if (waiting) { var f = waiting.f && Date.now() - waiting.t < 1500 ? waiting.f : null; waiting = null; hop(stop, a, f); return; }
    if (el.hidden || a !== anchor || el.parentNode !== a.parentNode) { el.hidden = false; attach(stop, a); }
    else place(stop, a); // 版面動了（上面的內容載入、祖先的動畫結束、轉向）：重新對齊
  }
  function hide() { el.hidden = true; hush(); quiet(); anchor = stop = waiting = watched = null; if (ro) ro.disconnect(); mo.disconnect(); }
  function seen(s) { // 這個停點這一場招呼過了嗎（sessionStorage）
    var list = [];
    try { list = JSON.parse(sessionStorage.getItem('rivereye-yz-hi') || '[]'); } catch (_) {}
    if (list.indexOf(s.name) >= 0) return true;
    list.push(s.name);
    try { sessionStorage.setItem('rivereye-yz-hi', JSON.stringify(list)); } catch (_) {}
    return false;
  }
  function arrive(s) { // 落地之後：第一次到的招呼，或剛回來的一句；其他時候有時說一句、有時看看四周
    var n = next, r = Math.random();
    next = null;
    talkT = Date.now();
    if (n) { if (n === 'back' && r < 0.3) run(3200, function () { Y.to('leaf', 1); pose({ happy: 1 }); say(pick('gift'), 2400); }); else say(pick(n), 2200); return; }
    if (s.name === 'story' && readT) { var away = Date.now() - readT > 8000; readT = 0; if (away) { ACT.wave(); say(pick('readBack'), 2400); return; } } // 讀完文章回到清單
    if ((s.hi || s.hiText) && !seen(s)) {
      var h = s.hiText && s.hiText();
      if (h) { say(h, 2600); return; } // 河川名片、時光的地方：說出名字
      if (s.name === 'home' && tourDue()) { ACT.wave(); tour(pick('tour')); return; } // 第一次來：問要不要帶你逛一圈（新手教學的入口）
      if (s.hi === 'greet') { ACT.wave(); say(greet(), 2600, 0); } else say(pick('hi-' + s.name, s.hi), 2400);
      return;
    }
    if (mode !== 'idle' || reduce.matches) return;
    if (r < 0.2) say(pick('arrive'), 1500);
    else if (r < 0.5) ACT[wpick({ look: 2, shake: 1, ruffle: 1, tilt: 1, flick: s.style === 'ledge' ? 0 : 1.5 })]();
  }

  function go(name) {
    if (off()) { quit(); root.classList.add('yz-off'); return; } // 剛關掉、還在揮手飛走時就換了畫面
    if (mode === 'away' || mode === 'drag' || mode === 'peek') return; // 飛走了、被抓著：回來時才去現在的畫面
    cancel(); hush(); quiet();
    rise = 0;
    el.style.translate = '';
    if (mode !== 'listen') mode = 'idle';
    var s = STOPS[name], f = from, a;
    from = null;
    if (!s) { if (f) bye(f, '', hide); else hide(); return; } // 這個畫面沒有停點：跳出畫面，不會一下子不見
    if (s.free) { // 沒有固定停點：挑一處看得到、不擋字的；內容還沒畫好就等（ensure）
      var t = nook();
      if (t) { hop(t[0], t[1], f); return; }
      stop = s; watch(s); anchor = null; waiting = { f: null, t: 0 };
      if (f) bye(f, '', function () { el.className = 'yz'; el.hidden = true; }); else el.hidden = true;
      return;
    }
    a = s.spots ? spot(s) : find(s.sel, rootOf(s));
    if (a) { hop(s, a, f); return; }
    if (s.gone && find(s.gone, rootOf(s))) { stop = s; watch(s); reading(f); return; }
    el.className = 'yz';
    hide(); // 停點還沒畫出來（故事清單、問問河的輸入框）：先藏著，畫好時 ensure 再帶出來
    stop = s;
    waiting = { f: f, t: Date.now() };
    watch(s);
  }
  function spot(s, strict) { // 挑這次停哪裡（strict：只要看得到的，沒有就不挑）：頭不會被頂列蓋住、在畫面裡的那幾個隨機挑（盡量不和上次一樣）；都不行就用第一個
    var bar = document.querySelector('.appbar'), top = bar ? bar.getBoundingClientRect().bottom : 0, ok = [], i, v, a, r, pk, y;
    if (!s.orig) s.orig = { sel: s.sel, style: s.style, fx: s.fx, fy: 0, dx: 0, dy: 0, face: null, scale: 0, sink: s.sink || 0, say: '' };
    for (i = 0; i < s.spots.length; i++) {
      v = assign(s.orig, s.spots[i]);
      a = find(v.sel, rootOf(s));
      if (!a) continue;
      r = a.getBoundingClientRect();
      y = r.top + r.height * (v.fy || 0) + (v.dy || 0); // 腳的位置：頭（依縮放）不會被頂列蓋住、腳在畫面裡
      if (y - ((Y.feet[1] - Y.head) * (v.scale || 1) - (v.style === 'ledge' ? v.sink || SINK : 0) - 8) >= top && y < innerHeight - 40) ok.push([i, a, v]);
    }
    if (strict && !ok.length) return null;
    for (i = 0; i < s.spots.length && !ok.length; i++) { v = assign(s.orig, s.spots[i]); a = find(v.sel, rootOf(s)); if (a) ok = [[i, a, v]]; } // 都放不下：照順序第一個找得到的
    if (!ok.length) ok = [[0, null, assign(s.orig, s.spots[0])]];
    pk = s.pri ? ok[0] : ok[Math.floor(Math.random() * ok.length)]; // pri：照順序，第一個放得下的（問問河：歡迎區在就站在那裡）
    if (!s.pri && ok.length > 1 && pk[0] === s.at && Math.random() < 0.7) pk = ok[(ok.indexOf(pk) + 1) % ok.length];
    v = pk[2];
    Object.keys(v).forEach(function (k) { s[k] = v[k]; });
    s.at = pk[0];
    if (v.face == null) s.face = s.fx > 0.7 ? -0.65 : s.fx < 0.3 ? 0.65 : sign() * 0.65; // 靠邊的面向內，中間的隨機
    return pk[1];
  }
  function home(f, n) { mode = 'idle'; next = n; from = f; go(view); } // 回到現在這個畫面的停點（f：從哪裡出發）

  /* ---------- 落腳處：畫面上任何方塊（卡片、按鈕、輸入框、區塊、標題）的上緣都能站 ----------
   * 被丟下來落在哪就站哪；自己挑地方時（捲動後跟上、站了一陣子擋到東西）只挑不擋東西的：牠身體的範圍裡取幾個點，打到字、按鈕、圖片就不行。 */
  var PERCH = 'button, a, input, textarea, img, h2, h3, section, article, form, li, [class*="card"], [class*="btn"], [class*="chip"], [class*="item"], [class*="hero"], [class*="block"], [class*="ask"]';
  var MINE = '.yz, .yz-say, .yz-fx, .yz-bug, .yz-stand', SOLID = 'a, button, input, textarea, select, label, img, svg, video, canvas, summary, [role="button"], .appbar, #siteNav, .install-bar, .toast, .leaflet-container';
  function inkAt(t, x, y) { // 這一點有沒有字：只看 t 自己的字實際佔的範圍（整行寬的標題右邊是空的，可以站）
    var r = document.createRange(), c, l, i;
    for (c = t.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 3 || !c.nodeValue.trim()) continue;
      r.selectNodeContents(c);
      l = r.getClientRects();
      for (i = 0; i < l.length; i++) if (x >= l[i].left - 4 && x <= l[i].right + 4 && y >= l[i].top - 4 && y <= l[i].bottom + 4) return true;
    }
    return false;
  }
  function edges() { var b = document.querySelector('.appbar'); return [b ? b.getBoundingClientRect().bottom : 0, ground() - 6]; } // 看得到的範圍：頂列下緣到分頁列上緣
  function boxes() { // 畫面上看得到的方塊
    var s0 = STOPS[view], r0 = s0 && rootOf(s0), e = edges(), out = [];
    if (!r0) return out;
    r0.querySelectorAll(PERCH).forEach(function (n) {
      var r = n.getBoundingClientRect();
      if (r.width < 44 || r.height < 18 || r.top < e[0] + 12 || r.top > e[1] - 4 || r.right < 24 || r.left > innerWidth - 24 || n.closest(MINE + ', [hidden], [aria-hidden="true"]')) return;
      out.push({ n: n, top: r.top, left: Math.max(0, r.left), right: Math.min(innerWidth, r.right) });
    });
    return out;
  }
  function free(x, y, k) { // 腳踩在 (x, y)、放大 k 倍：身體的範圍裡沒有字、按鈕、圖片
    var e = edges(), P = [[-20, -80], [0, -86], [20, -80], [-26, -52], [0, -54], [26, -52], [-22, -22], [22, -22]], i, l, j, t, c;
    k = k || 1;
    if (y - 88 * k < e[0] || y > e[1] + 8 || x < 32 * k || x > innerWidth - 32 * k) return false;
    for (i = 0; i < P.length; i++) {
      l = document.elementsFromPoint(x + P[i][0] * k, y + P[i][1] * k);
      for (j = 0; j < l.length && l[j].closest(MINE); j++);
      t = l[j];
      if (!t || t === document.documentElement || t === document.body) continue;
      if (t.closest(SOLID) || inkAt(t, x + P[i][0] * k, y + P[i][1] * k)) return false;
    }
    return true;
  }
  function boxOf(n) { // 跟著哪一層捲動：最近的直向捲動容器（加 .yz-rel 當定位基準），沒有就是畫面的根
    var r0 = rootOf(STOPS[view]), p, c;
    for (p = n.parentNode; p && p !== r0 && p !== document.body; p = p.parentNode) {
      c = getComputedStyle(p);
      if (/auto|scroll/.test(c.overflowY) && p.scrollHeight > p.clientHeight + 2) { if (c.position === 'static') p.classList.add('yz-rel'); return p; }
    }
    return r0 && getComputedStyle(r0).position === 'fixed' ? r0 : document.body; // 整頁捲動：放在 body（跟著頁面捲，不會被內容裡的圖層蓋住）
  }
  function sizeOn(w) { return w < 160 ? 0.82 : w < 300 ? 1 : 1.15; } // 站的地方越大，秧仔越大：按鈕、晶片上小一點，大卡片、區塊上大一點
  function perch(n, x) { // 站在 n 的上緣、x 那裡（臨時的停點：沿用這個畫面的配件、待機動作與台詞）
    var s0 = STOPS[view] || {}, r = n.getBoundingClientRect(), fx = clamp((x - r.left) / Math.max(1, r.width), 0, 1);
    return { name: view, node: n, box: boxOf(n), root: s0.root, z: s0.z, style: 'stand', fx: fx, fy: 0, dx: 0, dy: 0, scale: sizeOn(r.width), face: fx > 0.6 ? -0.65 : fx < 0.4 ? 0.65 : sign() * 0.65, gear: s0.gear, idle: s0.idle, talk: s0.talk, hi: s0.hi, hiText: s0.hiText, temp: true };
  }
  function inView(s, a) { // 固定停點（記錄、地圖）在不在看得到的範圍
    if (!a) return null;
    var r = a.getBoundingClientRect(), y = r.top + r.height * (s.fy || 0) + (s.dy || 0), e = edges();
    return y - (Y.feet[1] - Y.head) + sink(s) >= e[0] - 8 && y < e[1] + 40 ? a : null;
  }
  function nook(avoid, loose) { // 自己挑一個看得到、不擋東西的地方：先找這個畫面的停點，沒有再找任何方塊的上緣（avoid：不要現在站的；loose：不找停點）
    var s = STOPS[view], a, list, i, j, k, b, x;
    if (!s) return null;
    a = loose ? null : s.spots ? spot(s, true) : inView(s, find(s.sel, rootOf(s)));
    if (a && a !== avoid) return [s, a];
    list = boxes().filter(function (b) { return b.n !== avoid; });
    for (i = list.length - 1; i > 0; i--) { k = Math.floor(Math.random() * (i + 1)); b = list[i]; list[i] = list[k]; list[k] = b; }
    for (i = 0; i < list.length && i < 24; i++) {
      b = list[i];
      for (j = 0; j < 3; j++) { x = b.left + (b.right - b.left) * [0.86, 0.14, 0.5][j]; if (free(x, b.top, sizeOn(b.right - b.left))) return [perch(b.n, x), b.n]; }
    }
    return dock();
  }
  function dock() { // 哪裡都會擋到字：站在手機的分頁列上等（桌機的導覽在左邊就不站）；捲動之後再找
    var n = document.getElementById('siteNav'), r = n && n.getBoundingClientRect(), s0 = STOPS[view] || {};
    if (!r || !r.width || r.top < innerHeight / 2) return null;
    return [{ name: view, node: n, box: n, root: s0.root, z: 1, style: 'stand', fx: 0.86, fy: 0, dy: 4, scale: 0.85, face: -0.65, gear: s0.gear, idle: s0.idle, talk: s0.talk, hi: s0.hi, temp: true, dock: true }, n];
  }
  function wander() { // 閒著一陣子，自己跳到附近另一個看得到、不擋字的地方（問問河的舞台、地圖、聆聽不逛）
    if (!stop || stop.say || stop.z || stop === LISTEN || stop.dock || fly() || reduce.matches) return false;
    var t = nook(anchor, Math.random() < 0.5);
    if (!t || t[1] === anchor || t[0].dock) return false;
    if (Math.random() < 0.5) say(pick('wander'), 1000);
    later(600, function () { if (mode === 'idle' && !fly()) hop(t[0], t[1], shown()); });
    return true;
  }
  function rest(f, n) { // 回到不擋東西的地方（從 f 出發；n：到了說哪一類）
    cancel(); hush(); quiet();
    mode = 'idle';
    var t = nook();
    if (t) { if (n) next = n; hop(t[0], t[1], f); } else home(f, n);
  }
  function freeHere() { var r = el.getBoundingClientRect(), k = r.width / SIZE; return free(r.left + Y.feet[0] * k, r.top + Y.feet[1] * k, k); }
  function trail() { // 捲動時：站的地方要捲出畫面了，就飛起來停在畫面邊上拍翅膀跟著；捲動停了再找看得到的地方站（landHere）
    if (!Y || (mode !== 'idle' && mode !== 'sleep') || fly() || el.hidden || !stop || stop === LISTEN) return;
    var r = el.getBoundingClientRect(), k = r.width / SIZE, e = edges(), mid = r.top + (Y.head + Y.feet[1] - sink(stop)) / 2 * k, up = mid < e[0], y; // 身體的一半捲到頂列或分頁列後面
    if (!up && mid < e[1]) return;
    if (reduce.matches) return; // 減少動態：捲動停了直接出現在看得到的地方
    cancel(); hush(); quiet();
    mode = 'tag';
    y = up ? e[0] + 4 - Y.head : e[1] - Y.feet[1];
    lift(r.left + (r.width - SIZE) / 2, y, true);
    el.style.transformOrigin = '50% 60%';
    pose(assign(Y.REST, { yaw: (stop.face || 0.5) * 0.8, lean: 0.35, squash: 1.05, legL: 0.8, legR: 0.8, wingL: 1.1, wingR: 1.1, wtL: 0, wtR: 0, hp: up ? 0.12 : -0.2, wide: 1.15 }));
    flap(60000, 1.1, 8);
    anim = el.animate([{ transform: 'translateY(' + Math.round(r.top + (r.height - SIZE) - y) + 'px)' }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.3,1)' });
    anim.onfinish = function () { anim = null; };
    if (Math.random() < 0.3) say(pick('chase'), 1100, 0);
  }
  function landHere() { // 捲動停了：飛著跟過來的、或站的地方已經不在畫面裡，就找看得到的地方站
    scrollT = 0;
    if (!Y) return;
    var r = el.getBoundingClientRect(), e = edges(), end = bottom() ? 'bottom' : null;
    if (mode === 'tag') { rest({ left: r.left, top: r.top, width: r.width, height: r.height, off: true, way: wpick({ glide: 2, fly: 2, arc: 1, flip: 0.5 }) }, end); return; }
    if (mode === 'idle' && !fly() && stop && stop !== LISTEN && !el.hidden && (r.bottom < e[0] + 20 || r.top > e[1] - 20)) { rest(r, end); return; } // 捲太快沒跟上
    if (mode === 'idle' && !busy && !fly() && stop && stop.dock && Math.random() < 0.6) { var t = nook(); if (t && !t[0].dock) { if (end) next = end; hop(t[0], t[1], r); return; } } // 站在分頁列上等的：捲到有空位就過去
    soon(); // 橫向捲動的方塊（臨時站的地方）重新對齊
    if (end) remark(end, 3);
  }
  function atEnd(t) { return t && t.scrollHeight >= t.clientHeight + 400 && t.scrollTop + t.clientHeight >= t.scrollHeight - 80; } // 離底 80 px 內就算：捲到底的那一刻，最後的區塊還在浮上、頁面會再長一點
  function bottom() { // 捲到長頁面的最底（問問河會自己捲，不算）：一分鐘最多一次、一半的機會說一句。最後捲的可能是橫向的清單，整頁也要看
    if (view === 'chat' || Date.now() - bottomT < 60000 || !(atEnd(se) || atEnd(document.scrollingElement)) || Math.random() > 0.5) return false;
    bottomT = Date.now();
    return true;
  }
  function remark(kind, n) { // 找機會說一句：還在飛（換位置途中）就等落地再說，每 0.5 秒看一次
    if (ready2()) { reactT = Date.now(); say(pick(kind), 1500); }
    else if (n > 0 && Y && mode === 'idle' && fly()) setTimeout(function () { remark(kind, n - 1); }, 500);
  }
  function reading(f) { // 停點的畫面在給人讀東西（進故事讀文章）：說一句、揮手、飛出畫面；回到清單時再出場（讀完回來會問好不好看）
    anchor = null;
    waiting = { f: null, t: 0 };
    if (f) readT = Date.now();
    bye(f, f ? pick('read') : '', function () { el.className = 'yz'; el.hidden = true; });
  }
  function bye(r, text, done) { // 從 r（離開前的位置）揮手、跳起來飛出畫面，不會一下子不見
    cancel(); hush(); quiet();
    if (!r || !r.width || reduce.matches) { done(); return; }
    var side = r.left + r.width / 2 < innerWidth / 2 ? -1 : 1, wait = text ? 1100 : 160;
    el.hidden = false;
    lift(r.left, r.top, true);
    busy++;
    pose(assign(Y.REST, { yaw: -side * 0.5, hr: side * 0.08, happy: 1 }));
    if (text) { say(text, wait + 400, 0, -side); pose({ wingR: 1.6, wfR: 0.3, wtR: 0 }); wobble('wingR', 0.35, 3, 1); }
    later(wait, function () {
      var q = el.getBoundingClientRect(), tx = side > 0 ? innerWidth + 30 - q.left : -q.right - 30, ty = -Math.min(q.bottom + 40, 220), kf = [], i, t;
      pose(assign(Y.REST, { yaw: side * 1.1, squash: 1.06, lean: 0.45, legL: 0.9, legR: 0.9, hp: -0.15, happy: 1, wingL: 0.9, wingR: 0.9, wtL: 0, wtR: 0 }));
      flap(760, 1.2, 9);
      el.style.transformOrigin = '50% 60%';
      for (i = 0; i <= 16; i++) { t = i / 16; kf.push({ transform: 'translate(' + (tx * Math.pow(t, 1.6)).toFixed(1) + 'px,' + (ty * Math.sin(t * Math.PI / 2) - 18 * Math.sin(t * Math.PI)).toFixed(1) + 'px) rotate(' + (side * 12 * t).toFixed(1) + 'deg)' }); }
      anim = el.animate(kf, { duration: 760, easing: 'ease-in' });
      anim.onfinish = function () { anim = null; busy = 0; Y.clear(); el.style.transformOrigin = ''; hush(); done(); };
    });
  }

  /* ---------- 移動：每次隨機一種走法（拋物線、連跳、小跑步、拍翅飛、滑翔、空翻），都是 body 固定層上的一段 WAAPI ---------- */
  function ease(t) { return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t); }
  var PATH = { // (dx, dy, 距離) → { ms, at(t) → [x, y, 旋轉角] }：t=0 在出發點、t=1 在停點
    arc: function (dx, dy, d) { var h = (34 + Math.min(110, d * 0.28)) * (0.75 + Math.random() * 0.5); return { ms: Math.min(680, 340 + d * 0.5), at: function (t) { var e = ease(t); return [dx * (1 - e), dy * (1 - e) - h * 4 * t * (1 - t), 0]; } }; },
    flip: function (dx, dy, d) { var a = PATH.arc(dx, dy, d), s = dx > 0 ? -360 : 360; return { ms: a.ms + 140, at: function (t) { var p = a.at(t); p[2] = s * ease(clamp((t - 0.12) / 0.72, 0, 1)); return p; } }; },
    fly: function (dx, dy, d) { var h = 60 + Math.min(150, d * 0.35), s = dx > 0 ? -8 : 8; return { ms: Math.min(1100, 520 + d * 0.6), at: function (t) { var e = ease(t), b = Math.sin(Math.PI * t); return [dx * (1 - e), dy * (1 - e) - h * b + 7 * Math.sin(t * Math.PI * 6) * b, s * b]; } }; },
    glide: function (dx, dy, d) { var h = 50 + Math.min(120, d * 0.3); return { ms: Math.min(1250, 600 + d * 0.6), at: function (t) { var u = t < 0.3 ? Math.sin(t / 0.3 * Math.PI / 2) : 1 - Math.pow((t - 0.3) / 0.7, 1.7); return [dx * (1 - t), dy * (1 - t) - h * u, 5 * Math.sin(t * Math.PI * 3)]; } }; },
    hops: function (dx, dy, d) { var n = clamp(Math.round(d / 80), 2, 5), h = 16 + Math.random() * 12; return { ms: n * 260, n: n, at: function (t) { return [dx * (1 - t), dy * (1 - t) - h * Math.abs(Math.sin(Math.PI * n * t)), 0]; } }; },
    run: function (dx, dy, d) { var n = Math.max(3, Math.round(d / 22)), o = 1 + Math.min(10, d * 0.04) / d; return { ms: Math.min(950, 320 + d * 0.75), at: function (t) { var e = t < 0.85 ? t / 0.85 * o : o - (o - 1) * (t - 0.85) / 0.15; return [dx * (1 - e), dy * (1 - e) - 3 * Math.abs(Math.sin(Math.PI * n * t)), 0]; } }; } // 衝過頭一點再煞住
  };
  var MOVE = { // 飛行中的姿勢
    arc: function (ms) { pose({ squash: 1.14, lean: 0.22, legL: 0.6, legR: 0.6 }); flap(ms - 40, 0.9, 6.5); },
    flip: function (ms) { MOVE.arc(ms); Y.to('happy', 1); },
    fly: function (ms) { pose({ squash: 1.05, lean: 0.5, legL: 0.9, legR: 0.9, hp: -0.15, wingL: 0.9, wingR: 0.9, wtL: 0, wtR: 0 }); flap(ms - 60, 1.3, 8); },
    glide: function (ms) { pose({ lean: 0.3, legL: 0.7, legR: 0.7, hp: -0.1, calm: Math.random() < 0.5 ? 1 : 0 }); flap(ms * 0.3, 1.1, 8); later(ms * 0.3, function () { pose({ wingL: 1.35, wingR: 1.35, wtL: 0, wtR: 0 }); }); },
    hops: function (ms, P) {
      var t0 = performance.now();
      Y.to('lean', 0.15);
      Y.drive(function (now) { var t = (now - t0) / ms, g; if (t > 1) return false; g = Math.pow(Math.cos(((t * P.n) % 1) * Math.PI), 8); Y.off.squash += 0.08 - 0.3 * g; Y.off.legL += 0.45 * (1 - g); Y.off.legR += 0.45 * (1 - g); Y.off.wingL += 0.5 * (1 - g); Y.off.wingR += 0.5 * (1 - g); });
    },
    run: function (ms) { // 秧雞比較喜歡用跑的：前傾、腳飛快、尾巴一翹一翹
      var t0 = performance.now();
      pose({ lean: 0.42, hp: -0.12, wingL: 0.55, wingR: 0.55, tail: 0.3 });
      Y.drive(function (now) { var t = (now - t0) / 1000, s = Math.sin(t * 2 * Math.PI * 7); if (t * 1000 > ms) return false; Y.off.legL += 0.75 * s; Y.off.legR -= 0.75 * s; Y.off.tail += 0.25 * Math.abs(s); Y.off.roll += 0.04 * s; });
    }
  };
  function way(d, dy) {
    var bag = assign(WAYS);
    if (d < 120) bag.fly = bag.glide = 0;
    if (Math.abs(dy) > 140 || d < 50) bag.run = bag.hops = 0; // 往上下跑、跳很怪
    if (d > 700) bag.hops = 0;
    return (lastWay = wpick(bag, lastWay) || 'arc');
  }
  function hop(s, a, f) {
    el.hidden = false;
    attach(s, a);
    if (!f || reduce.matches) { settle(); appear(s); return; }
    var to = el.getBoundingClientRect(), k = scale(), x = to.left, y = to.top - sink(s);
    var dx = f.left - x, dy = (f.off ? f.top : clamp(f.top, -SIZE * 0.6, innerHeight - SIZE * 0.4)) - y;
    var dist = Math.sqrt(dx * dx + dy * dy), w, P, kf = [], dir = dx < -3 ? 1 : dx > 3 ? -1 : 0, i, p;
    if (dist < 6) { settle(); if (next) arrive(s); return; } // 就在原地：要說的話（回來了、到底了）照說
    w = f.way || way(dist, dy);
    P = PATH[w](dx, dy, dist);
    lift(x + (to.width - SIZE) / 2, y + (to.height - SIZE) * (k > 1 ? 1 : 0));
    el.style.transformOrigin = '50% 60%';
    for (i = 0; i <= 24; i++) { p = P.at(i / 24); kf.push({ transform: 'translate(' + p[0].toFixed(1) + 'px,' + p[1].toFixed(1) + 'px) rotate(' + p[2].toFixed(1) + 'deg)' }); }
    busy++;
    pose(assign(Y.REST, { squash: 0.74, yaw: dir * (w === 'run' ? 1.3 : 0.9), wingL: 0.3, wingR: 0.3 })); // 起跳前蹲低、側身轉向要去的方向，配件收起來
    anim = el.animate(kf, { duration: P.ms, delay: 110, easing: 'linear', fill: 'backwards' });
    later(110, function () { MOVE[w](P.ms, P); });
    anim.onfinish = function () {
      anim = null;
      if (!a.isConnected || !a.offsetWidth) a = anchorOf(s); // 飛行中停點被重畫了：找新的那個
      if (!a && s.temp) { busy = 0; home(el.getBoundingClientRect()); return; }
      if (!a && s.gone && find(s.gone, rootOf(s))) { busy = 0; reading(el.getBoundingClientRect()); return; } // 飛到一半開始讀文章
      if (!a) { busy = 0; el.className = 'yz'; el.hidden = true; anchor = null; waiting = { f: null, t: 0 }; soon(); return; } // 還沒畫好：畫好時由 ensure 帶出來
      attach(s, a);
      grow(s);
      Y.clear();
      var b = base(), trip = s.style !== 'ledge' && w !== 'fly' && w !== 'glide' && !next && Math.random() < 0.08;
      pose(assign(b, { squash: 0.76 })); // 落地壓扁，轉回停點的方向，換上這裡的配件
      later(90, function () { Y.to('squash', b.squash); });
      if (trip) { next = 'trip'; Y.to('wide', 1.3); wobble('roll', 0.2, 2.2, 0.9); wobble('hr', 0.3, 2.2, 0.9); later(950, function () { busy = 0; settle(); arrive(s); }); return; } // 沒站穩
      if (s.style !== 'ledge') { busy = 0; arrive(s); return; }
      anim = el.animate([{ transform: 'translateY(' + -sink(s) + 'px)' }, { transform: 'none' }], { duration: 320, delay: 200, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'backwards' }); // 躲到停點後面
      anim.onfinish = function () { anim = null; busy = 0; arrive(s); };
    };
  }
  function appear(s) { // 原本不在畫面上：從停點後面冒出來（或先探頭左右看）、彈出來、從上面掉下來、轉一圈出場
    if (anim) anim.cancel();
    if (reduce.matches) { anim = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 }); arrive(s); return; }
    busy++;
    var b = base(), k = s.style === 'ledge' ? (Math.random() < 0.4 ? 'peep' : 'rise') : s === LISTEN || s === POP || s === REVEAL ? 'pop' : wpick({ pop: 2, drop: 1.5, twirl: 1 }), ms = 520, ez = 'cubic-bezier(.2,.8,.3,1)', kf, top;
    if (k === 'rise') kf = [{ transform: 'translateY(' + (sink(s) + 40) + 'px)' }, { transform: 'translateY(-6px)', offset: 0.65 }, { transform: 'none' }];
    else if (k === 'peep') {
      ms = 1500; ez = 'ease-in-out';
      top = Math.round(sink(s) * 0.6);
      kf = [{ transform: 'translateY(' + (sink(s) + 40) + 'px)' }, { transform: 'translateY(' + top + 'px)', offset: 0.22 }, { transform: 'translateY(' + top + 'px)', offset: 0.7 }, { transform: 'translateY(-6px)', offset: 0.88 }, { transform: 'none' }];
      Y.to('wide', 1.2);
      later(380, function () { Y.to('hy', b.hy + 0.6, 700, 0.7); });
      later(760, function () { Y.to('hy', b.hy - 0.5, 700, 0.7); });
      later(1150, function () { pose({ hy: b.hy, wide: 1 }); });
    } else if (k === 'drop') {
      ms = 640; ez = 'linear';
      top = Math.min(260, el.getBoundingClientRect().top + SIZE);
      kf = [{ transform: 'translateY(' + -top + 'px)', opacity: 0, easing: 'cubic-bezier(.5,0,1,1)' }, { transform: 'none', opacity: 1, offset: 0.72, easing: 'ease-out' }, { transform: 'translateY(-8px)', opacity: 1, offset: 0.86, easing: 'ease-in' }, { transform: 'none', opacity: 1 }];
      pose({ wingL: 1.2, wingR: 1.2, wtL: 0, wtR: 0, legL: 0.3, legR: 0.3, wide: 1.2 });
      flap(460, 0.8, 8);
      later(460, function () { pose(assign(b, { squash: 0.72 })); later(90, function () { Y.to('squash', b.squash); }); });
    } else {
      kf = [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }];
      if (k === 'twirl') { ms = 700; Y.set('yaw', b.yaw - 2 * Math.PI); Y.to('yaw', b.yaw, 70, 0.95); Y.to('happy', 1); }
    }
    if (k === 'rise' || k === 'pop') { Y.to('squash', 0.7); later(160, function () { Y.to('squash', b.squash); }); }
    anim = el.animate(kf, { duration: ms, easing: ez });
    anim.onfinish = function () { anim = null; busy = 0; settle(); arrive(s); };
  }

  /* ---------- 動作 ---------- */
  function hopUp(height, ms) { // 原地跳一下（整個元素移動，合成器）
    if (reduce.matches) return;
    if (anim) anim.cancel();
    anim = el.animate([{ transform: 'none', easing: 'cubic-bezier(.2,.7,.4,1)' }, { transform: 'translateY(' + -height + 'px)', offset: 0.45, easing: 'cubic-bezier(.6,0,.8,.4)' }, { transform: 'none' }], { duration: ms || 440 });
    anim.onfinish = function () { anim = null; };
  }
  function jump(text, height) {
    height = height || 28;
    busy++;
    pose({ squash: 0.8, hy: 0, hp: base().hp - 0.05, yaw: 0 });
    if (text) say(text, 1800, reduce.matches ? 0 : height);
    later(80, function () {
      pose({ squash: 1.14, happy: 1, beak: 0.45, wingL: 0.9, wingR: 0.9 });
      hopUp(height);
      later(reduce.matches ? 300 : 440, function () {
        var b = base();
        pose({ squash: 0.82, beak: 0, wingL: b.wingL, wingR: b.wingR });
        later(90, function () { Y.to('squash', b.squash); });
        later(380, function () { Y.to('happy', base().happy); busy = Math.max(0, busy - 1); });
      });
    });
  }
  function blink(twice) {
    var b = base();
    if (b.happy || b.calm) return;
    Y.to('blink', 0.05, 1600, 1);
    later(95, function () { Y.to('blink', 1); });
    if (twice) later(260, function () { Y.to('blink', 0.05, 1600, 1); later(95, function () { Y.to('blink', 1); }); });
  }
  function cr(P, t) { // Catmull-Rom：穿過每個控制點的平滑曲線（t 夾在 0–1：rAF 的時間戳可能比註冊那一刻早）
    var n = P.length - 1, x = clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(x)), u = x - i, a = P[Math.max(0, i - 1)], b = P[i], c = P[i + 1], d = P[Math.min(n, i + 2)];
    return [0, 1].map(function (k) { return 0.5 * (2 * b[k] + (c[k] - a[k]) * u + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u * u * u); });
  }
  var ACT = {
    blink: function () { blink(Math.random() < 0.25); },
    look: function () { // 鳥轉頭是一頓一頓的：硬彈簧、分段
      var b = base(), s = sign();
      run(1700, function () {
        Y.to('hy', b.hy + s * 0.35, 700, 0.7); Y.to('hp', b.hp - 0.05 + Math.random() * 0.12, 700, 0.7);
        later(550, function () { Y.to('hy', b.hy + s * 0.7, 700, 0.7); });
        later(1150, function () { Y.to('hy', b.hy - s * 0.2, 700, 0.7); });
      });
    },
    tilt: function () { run(900, function () { Y.to('hr', base().hr + sign() * 0.28); }); },
    ruffle: function () { run(450, function () { flap(380, 0.35, 8); }); },
    flick: function () { run(800, function () { wobble('tail', 0.55, 4, 0.75, true); }); }, // 白腹秧雞走路時尾巴一翹一翹
    preen: function () { var s = sign(); run(1500, function () { var o = { hy: s * 1.15, hp: 0.5, hr: -s * 0.2, calm: 1 }; o['wing' + (s < 0 ? 'L' : 'R')] = 0.25; pose(o); wobble('hy', 0.12, 3, 1.3); }); }, // 用嘴理翅膀
    peck: function () { // 低頭啄地，兩三下（秧雞在地上找蟲吃）
      var n = 2 + Math.floor(Math.random() * 2), i;
      function down() { Y.to('hp', 0.55, 900, 0.75); Y.to('lean', 0.45, 600, 0.8); later(170, function () { Y.to('hp', base().hp, 700, 0.7); Y.to('lean', base().lean, 500, 0.8); }); }
      run(450 * n + 300, function () {
        for (i = 0; i < n; i++) later(i * 450, down);
        if (Math.random() < 0.4) later(450 * n, function () { say('這裡有小蟲嗎？', 1600); });
      });
    },
    wiggle: function () { run(1400, function () { pose({ happy: 1, beak: 0.25 }); wobble('roll', 0.12, 2.4, 1.25); wobble('hr', 0.16, 2.4, 1.25); hopUp(8, 360); }); }, // 開心扭一扭
    puff: function () { run(1200, function () { pose({ squash: 0.88, calm: 1 }); wobble('roll', 0.1, 8, 0.6); later(650, function () { Y.to('squash', 1.04); }); }); }, // 蓬起羽毛抖一抖
    stretch: function () { var k = sign() < 0 ? 'L' : 'R'; run(1700, function () { var o = { tail: 0.45, hp: -0.1 }; o['wing' + k] = 0.9; o['wf' + k] = -1.2; o['wt' + k] = 0.8; o['leg' + k] = 0.7; pose(o); }); }, // 同一邊的翅膀和腳一起往後伸展
    turn: function () { // 回頭看後面
      run(1900, function () {
        var b = base(), d = b.yaw < 0 ? 1 : -1;
        Y.to('yaw', b.yaw + d * 2.2, 90, 0.75); Y.to('hy', b.hy - d * 0.3);
        later(1000, function () { Y.to('yaw', b.yaw, 90, 0.75); Y.to('hy', b.hy); if (Math.random() < 0.35) say(pick('turn'), 1400); });
      });
    },
    sneeze: function () {
      run(1300, function () {
        pose({ hp: base().hp - 0.25, beak: 0.35, wide: 0.85, squash: 1.05 });
        later(500, function () { pose({ hp: base().hp + 0.35, beak: 0.5, blink: 0.05, squash: 0.85, lean: base().lean + 0.25 }); fx('spark', 38); hopUp(6, 260); say('哈啾！', 1000); });
        later(800, function () { pose({ beak: 0, blink: 1, lean: base().lean }); });
      });
    },
    doze: function () { // 打瞌睡：頭慢慢垂下去，猛然驚醒
      run(3200, function () {
        var b = base();
        Y.to('calm', 1, 200, 0.9); Y.to('hp', b.hp + 0.4, 25, 1); Y.to('hr', b.hr + 0.15, 25, 1);
        later(2300, function () { pose({ calm: 0, wide: 1.35, hp: b.hp - 0.1, hr: b.hr }); fx('bang'); hopUp(5, 240); });
        later(2800, function () { if (Math.random() < 0.5) say(pick('doze'), 1400); });
      });
    },
    dance: function () { // 左右搖擺、翅膀輪流舉高、冒音符
      if (reduce.matches) return;
      run(2600, function () {
        var t0 = performance.now(), legs = stop.style !== 'ledge';
        pose({ happy: 1, beak: 0.25 });
        Y.drive(function (now) {
          var t = (now - t0) / 1000, s = Math.sin(t * 2 * Math.PI * 1.7);
          if (t > 2.4) return false;
          Y.off.roll += 0.12 * s; Y.off.hr += 0.2 * s; Y.off.yaw += 0.25 * s; Y.off.y += 0.04 * Math.abs(s);
          Y.off.wingL += 0.7 * Math.max(0, s); Y.off.wingR += 0.7 * Math.max(0, -s);
          if (legs) { Y.off.legL -= 0.4 * Math.max(0, s); Y.off.legR -= 0.4 * Math.max(0, -s); }
        });
        fx('note'); later(900, function () { fx('note', 30); }); later(1700, function () { fx('note', 6); });
      });
    },
    sunbathe: function () { run(3000, function () { pose({ wingL: 1.25, wingR: 1.25, wtL: 0, wtR: 0, wfL: 0.2, wfR: 0.2, hp: -0.35, calm: 1, hr: 0 }); later(700, function () { if (Math.random() < 0.6) say(night() ? '星星好多～' : '曬太陽好舒服～', 1800); }); }); }, // 張開翅膀曬太陽（晚上看星星）
    bug: function () { // 一隻小蝴蝶飛過來，頭跟著轉；有時候一口抓到，有時候跑掉
      if (reduce.matches || fly()) return;
      var k = scale(), p = pos(), hc = [p[0] + Y.feet[0], p[1] + Y.feet[1] - (Y.feet[1] - Y.headC) * k], f = (stop.face || 0) < 0 ? -1 : 1, got = Math.random() < 0.55, ms = 3000, t0;
      var C = [[-f * 150, -100], [f * 40, -70], [f * 75, -10], [-f * 25, -55], [f * 55, -45], got ? [f * 34, 4] : [f * 200, -150]], kf = [], i, q;
      var n = document.createElement('span');
      n.className = 'yz-bug';
      n.style.zIndex = zUp();
      n.innerHTML = '<i></i><i></i>';
      n.style.left = hc[0] + 'px';
      n.style.top = hc[1] + 'px';
      for (i = 0; i <= 40; i++) { q = cr(C, i / 40); kf.push({ transform: 'translate(' + q[0].toFixed(1) + 'px,' + q[1].toFixed(1) + 'px) scale(' + (got && i > 37 ? 0.2 : 1) + ')', opacity: i < 3 || (got && i > 37) ? 0 : 1 }); }
      el.parentNode.insertBefore(n, el);
      n.animate(kf, { duration: ms, easing: 'linear' }).onfinish = function () { n.remove(); };
      run(ms + 900, function () {
        t0 = performance.now();
        Y.to('wide', 1.15);
        Y.drive(function (now) { var t = (now - t0) / ms, c, w; if (t > 0.95) return false; c = cr(C, t); w = Math.min(1, t * 4); Y.off.hy += clamp(c[0] / 110, -0.9, 0.9) * w; Y.off.hp += clamp(c[1] / 220, -0.45, 0.3) * w; });
        if (got) {
          later(ms * 0.86, function () { Y.to('beak', 0.55); Y.to('lean', base().lean + 0.2); });
          later(ms * 0.95, function () { pose({ beak: 0, happy: 1, lean: base().lean }); say(pick('caught'), 1500); });
        } else later(ms * 0.9, function () { pose({ hp: base().hp + 0.15, calm: 0.6, wide: 1 }); say(pick('missed'), 1500); });
      });
    },
    tailshow: function () { // 轉身翹尾巴，露出紅褐色的尾下（白腹秧雞的招牌），回頭看你
      run(2400, function () {
        var b = base(), d = b.yaw < 0 ? -1 : 1;
        Y.to('yaw', b.yaw + d * 2.1, 120, 0.8); Y.to('hy', -d * 0.9);
        later(450, function () { wobble('tail', 0.6, 4.5, 1.2, true); });
        if (Math.random() < 0.5) later(600, function () { say(pick('tail'), 1600); });
        later(1700, function () { Y.to('yaw', b.yaw, 120, 0.8); Y.to('hy', b.hy); });
      });
    },
    hopabout: function () { // 往旁邊跳兩下再跳回來
      if (reduce.matches) return;
      run(1900, function () {
        var d = sign() * 22, b = base();
        Y.to('yaw', d > 0 ? 1.2 : -1.2);
        if (anim) anim.cancel();
        anim = el.animate([{ transform: 'none' }, { transform: 'translate(' + d / 2 + 'px,-14px)', offset: 0.18 }, { transform: 'translate(' + d + 'px,0)', offset: 0.36 }, { transform: 'translate(' + d + 'px,0)', offset: 0.55 }, { transform: 'translate(' + d / 2 + 'px,-14px)', offset: 0.73 }, { transform: 'none', offset: 0.91 }, { transform: 'none' }], { duration: 1800, easing: 'ease-in-out' });
        anim.onfinish = function () { anim = null; };
        [330, 1310].forEach(function (t) { later(t, function () { Y.to('squash', 0.82); later(90, function () { Y.to('squash', 1); }); }); });
        later(850, function () { Y.to('yaw', d > 0 ? -1.2 : 1.2); });
        later(1700, function () { Y.to('yaw', b.yaw); });
      });
    },
    drink: function () { // 低頭喝水，抬頭吞下去（鳥喝水要仰頭）
      run(2600, function () {
        var b = base();
        [0, 1100].forEach(function (t) {
          later(t, function () { Y.to('lean', 0.5, 300, 0.8); Y.to('hp', 0.7, 400, 0.8); });
          later(t + 380, function () { Y.to('lean', b.lean, 200, 0.7); Y.to('hp', -0.45, 300, 0.6); Y.to('calm', 1); });
          later(t + 900, function () { Y.to('calm', 0); Y.to('hp', b.hp); });
        });
      });
    },
    laugh: function () { run(1600, function () { pose({ happy: 1, beak: 0.3, hp: base().hp - 0.12 }); wobble('roll', 0.08, 5, 1.2); wobble('beak', 0.2, 6, 1.2, true); if (Math.random() < 0.6) say(pick('laugh'), 1400); }); }, // 讀到好笑的地方
    wow: function () { run(1500, function () { pose({ wide: 1.35, beak: 0.3, hp: base().hp - 0.15 }); fx('bang'); if (Math.random() < 0.6) say(pick('wow'), 1400); }); },
    ponder: function () { run(2200, function () { pose({ hr: base().hr + 0.3, hp: -0.2, hy: base().hy + sign() * 0.3 }); later(400, function () { say(pick('ponder'), 1600); }); }); },
    snap: function () { // 拿相機拍你：舉起、喀嚓、閃光
      run(2400, function () {
        pose({ cam: 1, wfL: 1.6, wfR: 1.6, wingL: -0.7, wingR: -0.7, wtL: 0.9, wtR: 0.9, hy: -base().yaw * 0.55, hp: 0.05 });
        later(900, function () { pose({ happy: 1 }); fx('spark', 6); fx('spark', 34); say('喀嚓！拍到你了', 1500); });
      });
    },
    note: function () { // 拿筆記本記一下
      run(2600, function () {
        pose({ note: 1, wfL: 1.35, wingL: -0.55, wtL: 0.8, wfR: 1.55, wingR: -0.35, wtR: 0.9, hp: 0.35 });
        later(400, function () { wobble('wfR', 0.12, 4, 1.7); wobble('hr', 0.06, 2, 1.7); });
        if (Math.random() < 0.5) later(500, function () { say('記一下…', 1500); });
      });
    },
    sing: function () { run(2000, function () { pose({ calm: 1, hp: -0.14 }); wobble('beak', 0.32, 2.2, 1.9, true); wobble('hr', 0.12, 1.1, 1.9); fx('note'); later(800, function () { fx('note', 30); }); say(pick('sing'), 1900); }); },
    wave: function () { run(1600, function () { pose({ wingR: 1.6, wfR: 0.3, wtR: 0, happy: 1, beak: 0.3 }); wobble('wingR', 0.35, 3, 1.4); }); },
    leaf: function () { // 葉子掉到頭上，抬頭看、甩掉
      run(3000, function () {
        Y.to('leaf', 1); pose({ hp: -0.3, wide: 1.2 }); fx('bang'); say('咦？', 1200);
        later(1200, function () { wobble('hy', 0.35, 3.5, 0.9); });
        later(2000, function () { Y.to('leaf', 0); pose({ happy: 1, hp: 0, wide: 1 }); });
      });
    },
    peekaboo: function () { // 躲到停點後面再冒出來
      if (stop.style !== 'ledge') { ACT.wiggle(); return; }
      if (reduce.matches) return;
      run(1700, function () {
        if (anim) anim.cancel();
        anim = el.animate([{ transform: 'none' }, { transform: 'translateY(48px)', offset: 0.25 }, { transform: 'translateY(48px)', offset: 0.6 }, { transform: 'translateY(-6px)', offset: 0.85 }, { transform: 'none' }], { duration: 1600, easing: 'ease-in-out' });
        anim.onfinish = function () { anim = null; };
        later(1000, function () { pose({ happy: 1, beak: 0.4 }); fx('bang'); });
      });
    },
    bob: function () { run(2600, function () { pose({ calm: 1 }); wobble('hp', 0.12, 1.6, 2.5, true); wobble('hr', 0.08, 0.8, 2.5); fx('note'); later(1200, function () { fx('note', 30); }); }); },
    page: function () { run(1500, function () { Y.to('page', 1); later(1400, function () { Y.set('page', 0); }); }); },
    peek: function () { run(1600, function () { pose({ hp: -0.12, hy: 0.25, wide: 1.1 }); later(600, blink); }); }, // 從書上抬頭看你
    mag: function () { run(2600, function () { pose({ mag: 1, wfR: 2.1, wingR: -0.15, wtR: 1.0, hp: 0.12, wide: 1.15 }); wobble('wfR', 0.12, 0.8, 2.3); }); },
    bino: function () { run(3400, function () { pose({ bino: 1, hy: 0, wfL: 2.0, wfR: 2.0, wingL: -0.45, wingR: -0.45, wtL: 0.9, wtR: 0.9, hp: -0.08 }); later(500, function () { wobble('hy', 0.3, 0.35, 2.6); }); later(2600, function () { if (Math.random() < 0.5) { fx('bang'); Y.to('wide', 1.25); } }); }); }, // 側身看遠方，鏡筒才看得出來
    map: function () {
      run(3200, function () {
        pose({ map: 1, wfL: 1.25, wfR: 1.25, wingL: -0.5, wingR: -0.5, wtL: 0.3, wtR: 0.3, hp: 0.28 });
        later(1100, function () { Y.to('hr', 0.18); });
        later(2000, function () { Y.to('hr', -0.12); Y.to('happy', 1); });
      });
    },
    balance: function () { run(2000, function () { pose({ wingL: 1.25, wingR: 1.25, wtL: 0, wtR: 0, wide: 1.2, beak: 0.2 }); wobble('roll', 0.16, 1.4, 1.8); wobble('lean', 0.12, 0.9, 1.8); if (Math.random() < 0.5) say(pick('balance'), 1500); }); },
    peer: function () { run(2200, function () { pose({ hp: 0.6, lean: 0.25, wide: 1.15, hy: 0 }); later(600, function () { wobble('hr', 0.15, 1.2, 1.2); if (Math.random() < 0.5) say(pick('peer'), 1400); }); }); }, // 彎腰看下面的內容
    mumble: function () { var t = anchor && textOf(anchor); if (!t) return; run(2400, function () { pose({ hp: 0.35, wide: 1.1 }); later(400, function () { say(pick('mumble').replace('{t}', t), 2000); }); }); }, // 唸出站的地方的標題
    patrol: function () { // 沿著站的方塊上緣走過去、再走回來
      if (reduce.matches || !anchor) return;
      var r = anchor.getBoundingClientRect(), b = el.getBoundingClientRect(), cx = b.left + b.width / 2, k = scale(), L = Math.max(0, cx - r.left - 34), R = Math.max(0, r.right - 34 - cx), dir = R > L ? 1 : -1, d = Math.min(130, dir > 0 ? R : L) / k, ms, tot;
      if (d < 30) { ACT.peer(); return; }
      ms = 700 + d * 9; tot = ms * 2 + 700;
      run(tot, function () {
        function steps(dur) { var t0 = performance.now(); Y.drive(function (now) { var t = (now - t0) / 1000, s = Math.sin(t * 2.6 * 2 * Math.PI); if (t * 1000 > dur) return false; Y.off.legL += 0.5 * s; Y.off.legR -= 0.5 * s; Y.off.roll += 0.05 * s; Y.off.y += 0.05 * Math.abs(s); Y.off.tail += 0.2 * Math.abs(s); }); }
        Y.to('yaw', 1.3 * dir);
        later(150, function () { steps(ms); });
        if (anim) anim.cancel();
        anim = el.animate([{ transform: 'none' }, { transform: 'none', offset: 150 / tot }, { transform: 'translateX(' + (dir * d).toFixed(1) + 'px)', offset: (150 + ms) / tot }, { transform: 'translateX(' + (dir * d).toFixed(1) + 'px)', offset: (550 + ms) / tot }, { transform: 'none', offset: (550 + ms * 2) / tot }, { transform: 'none' }], { duration: tot, easing: 'linear' });
        anim.onfinish = function () { anim = null; };
        later(200 + ms, function () { Y.to('yaw', 0.2 * dir); Y.to('hp', 0.3); });
        later(500 + ms, function () { Y.to('hp', base().hp); Y.to('yaw', -1.3 * dir); later(50, function () { steps(ms); }); });
        later(600 + ms * 2, function () { Y.to('yaw', base().yaw); });
      });
    },
    walk: function () { // 往右走幾步、轉身走回來
      if (reduce.matches) return;
      run(2600, function () {
        function steps() { var t0 = performance.now(); Y.drive(function (now) { var t = (now - t0) / 1000, s = Math.sin(t * 2.6 * 2 * Math.PI); if (t > 0.95) return false; Y.off.legL += 0.5 * s; Y.off.legR -= 0.5 * s; Y.off.roll += 0.05 * s; Y.off.y += 0.05 * Math.abs(s); Y.off.tail += 0.2 * Math.abs(s); }); }
        Y.to('yaw', 1.3);
        later(200, steps);
        if (anim) anim.cancel();
        anim = el.animate([{ transform: 'none' }, { transform: 'none', offset: 0.08 }, { transform: 'translateX(28px)', offset: 0.46 }, { transform: 'translateX(28px)', offset: 0.54 }, { transform: 'none', offset: 0.92 }, { transform: 'none' }], { duration: 2500 });
        anim.onfinish = function () { anim = null; };
        later(1250, function () { Y.to('yaw', -1.3); later(150, steps); });
        later(2350, function () { Y.to('yaw', 0); });
      });
    },
    shake: function () { run(1000, function () { pose({ calm: 1 }); wobble('roll', 0.16, 7, 0.8); wobble('hr', 0.3, 7, 0.8); }); }, // 像剛從水裡出來那樣甩一甩
    sit: function () { // 坐在站的方塊邊上晃腳：整隻往下沉到屁股貼著邊（腳垂在方塊前面），兩腳輪流往前踢
      if (reduce.matches) return;
      var ms = 3400 + Math.random() * 1400, d = Math.round(0.42 * Y.ppu);
      run(ms, function () {
        var t0 = performance.now();
        if (anim) anim.cancel();
        anim = el.animate([{ transform: 'none' }, { transform: 'translateY(' + d + 'px)', offset: 0.1 }, { transform: 'translateY(' + d + 'px)', offset: 0.9 }, { transform: 'none' }], { duration: ms, easing: 'ease-in-out' });
        anim.onfinish = function () { anim = null; };
        pose({ squash: 0.94, tail: 0.35, wingL: 0.1, wingR: 0.1, happy: Math.random() < 0.5 ? 1 : 0 });
        Y.drive(function (now) { var t = (now - t0) / 1000, s = Math.sin(t * 2 * Math.PI * 1.2), w; if (t * 1000 > ms - 450) return false; w = clamp((t - 0.35) / 0.4, 0, 1); Y.off.legL += (-0.4 + 0.5 * s) * w; Y.off.legR += (-0.4 - 0.5 * s) * w; Y.off.hr += 0.06 * s * w; });
        if (Math.random() < 0.5) later(800, function () { say(pick('sit'), 1700); });
      });
    },
    kwak: function () { kwak(pick('call')); }, // 黃昏、清晨愛叫
    nibble: function () { // 滑鼠停在牠身上：抬頭看游標、啄兩下
      run(1500, function () {
        var b = base();
        pose({ hp: b.hp - 0.35, wide: 1.2 });
        [350, 720].forEach(function (t) { later(t, function () { Y.to('beak', 0.5); Y.to('hp', b.hp - 0.55, 900, 0.6); }); later(t + 150, function () { Y.to('beak', 0); Y.to('hp', b.hp - 0.35, 700, 0.7); }); });
        later(450, function () { say(pick('cursor'), 1400); });
      });
    }
  };
  function kwak(text) { // 張嘴叫「苦哇」，嘴巴跟著叫聲開合
    run(1900, function () {
      var t0 = performance.now();
      pose({ hp: -0.25, wide: 1.1 });
      call('kwak', 2);
      Y.drive(function (now) { var t = (now - t0) / 1000, ph = t % 0.44; if (t > 0.9) return false; if (ph < 0.37) Y.off.beak += 0.45 * Math.sin(ph / 0.37 * Math.PI); });
      say(text, 1900);
    });
  }
  function chime() { // 整點報時：像布穀鳥鐘，叫兩聲「苦哇」報幾點
    var d = new Date(), h = d.getHours();
    if (d.getMinutes() || chimeH === h) return false;
    chimeH = h;
    kwak((h < 5 ? '半夜' : h < 11 ? '早上' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上') + (h % 12 || 12) + ' 點了！苦哇～');
    return true;
  }
  function doIdle() {
    if (mode !== 'idle') { blink(); return; }
    var w = 0, on = {}, h = new Date().getHours(); // 依站的地方多幾種動作：小小的按鈕上保持平衡；大卡片上沿邊走、彎腰看下面；有標題的唸出來；坐在邊上晃腳
    if (anchor && stop.style !== 'ledge' && !stop.say && !stop.dock && !fly()) {
      w = anchor.getBoundingClientRect().width;
      if (w && w < 170) on.balance = 2;
      if (w > 280 && !stop.z) { on.patrol = 1.5; on.peer = 1; }
      if (!stop.z && textOf(anchor)) on.mumble = 1.2;
      if (!stop.z && w > 60) on.sit = 0.9;
    }
    if (h >= 17 && h < 20 || h >= 4 && h < 7) on.kwak = 0.8; // 白腹秧雞黃昏、清晨最愛叫
    var n = wpick(assign(IDLE, stop.style === 'ledge' ? null : STAND, stop.idle, on), lastIdle);
    if (n !== 'blink') lastIdle = n;
    ACT[n]();
  }
  function idle() { // 每隔幾秒一個小動作（20 秒沒人碰就放慢，少畫一點）；畫面外、背景分頁、減少動態時不做。久沒動偶爾自言自語，再久伸懶腰睡著，睡夠了自己醒來
    var g = gen; // 關掉又馬上打開：舊的那一串停下來，不會兩串一起跑
    setTimeout(function () {
      if (!Y || g !== gen) return;
      ensure();
      var now = Date.now(), still = now - lastAct;
      if (stop && stop.until && now > stop.until && mode === 'idle' && !busy && !fly() && shown()) { stop.until = 0; if (!freeHere()) { say(pick('perch'), 1200); later(900, function () { rest(shown()); }); } } // 被丟到的地方擋到東西：待一陣子再回不擋的地方
      if (stop && stop.dock && mode === 'idle' && !busy && !fly() && !document.hidden && Math.random() < 0.5) { var t = nook(); if (t && !t[0].dock) { hop(t[0], t[1], shown()); idle(); return; } } // 在分頁列上等的：內容畫好、有空位就過去
      if (offerCb) { idle(); return; } // 正在問你（帶你逛、加到主畫面）：等你回答，不做會說話的小動作蓋掉問題
      if (!document.hidden && !busy && !reduce.matches && stop && shown()) {
        if (mode === 'sleep' && now - sleptAt > 150000 + Math.random() * 90000) rouse();
        else if (mode === 'idle' && still > napAt) yawn();
        else if (mode === 'idle' && chime()) talkT = now;
        else if (mode === 'idle' && still > 15000 && now - talkT > 22000 && Math.random() < 0.4) { talkT = now; if (!(stop.name === 'home' && askInstall())) say(chatter(), 2800); }
        else if (mode === 'idle' && still > 8000 && now - movedT > 25000 + Math.random() * 30000 && Math.random() < 0.35 && wander()) movedT = now; // 自己到處逛
        else doIdle();
      }
      idle();
    }, Date.now() - lastAct > 20000 ? 4000 + Math.random() * 5000 : 2000 + Math.random() * 3500);
  }
  function yawn() { run(1500, function () { pose({ wingL: 1.5, wingR: 1.5, wtL: 0, wtR: 0, beak: 0.55, calm: 1, squash: 1.12, hp: -0.2 }); }); later(1550, sleep); } // 伸懶腰、打哈欠，接著睡著
  function sleep() { if (busy || mode !== 'idle' || !shown()) return; mode = 'sleep'; sleptAt = Date.now(); hush(); settle(); fx('z'); zT = setInterval(function () { fx('z', 14 + Math.random() * 12); }, 1600); }
  function wake() { mode = 'idle'; napAt = nap(); quiet(); hush(); settle(); call('squeak'); jump(pick('wake'), 16); }
  function rouse() { // 睡飽了自己醒來
    mode = 'idle'; napAt = nap(); lastAct = Date.now(); quiet();
    run(1700, function () { pose({ wingL: 1.4, wingR: 1.4, wtL: 0, wtR: 0, beak: 0.5, squash: 1.1, hp: -0.2, calm: 1 }); later(900, function () { pose({ beak: 0, calm: 0 }); say(pick('rouse'), 1600); }); });
  }
  function dizzy() {
    run(1500, function () {
      say(pick('dizzy'), 1600);
      call('warble');
      Y.to('blink', 0.45);
      var t0 = performance.now();
      Y.drive(function (now) { var t = (now - t0) / 1000, d = 1 - t / 1.4; if (t > 1.4) return false; Y.off.hr += 0.42 * Math.sin(t * 13) * d; Y.off.hy += 0.35 * Math.sin(t * 8) * d; Y.off.yaw += 0.22 * Math.sin(t * 6) * d; });
    });
  }
  function shy() { run(1700, function () { pose({ blush: 1, happy: 1, hy: -0.55, wfR: 2.3, wingR: -0.75, wtR: 1.2 }); say(pick('shy'), 1600); fx('heart'); call('peep'); }); }

  /* ---------- 戳：每次的反應隨機（不連續重複）；一直戳會不耐煩、警告，警告後再戳就真的飛走 ----------
   * irk 是不耐煩的程度：每戳一下 +1，每 4 秒消 1（兩秒戳一下，大約第六下開始不耐煩、第九下警告）。連點時只縮一下、叫一聲（不換台詞）。 */
  function annoy(n) { var now = Date.now(); irk = Math.max(0, irk - (now - irkT) / 4000) + n; irkT = now; return irk; }
  function react(bag) { var n = wpick(bag, lastPoke); lastPoke = n; REACT[n](); }
  var REACT = {
    jump: function () { jump(pick('poke')); call(wpick({ chirp: 2, tweet: 2, kwak: 1, trill: 1 })); },
    startle: function () { run(1200, function () { pose({ wide: 1.4, beak: 0.4, squash: 0.86, wingL: 1.1, wingR: 1.1, wtL: 0, wtR: 0, hp: base().hp - 0.1 }); fx('bang'); hopUp(12, 380); call('squeak'); say(pick('startle'), 1300, 12); later(450, function () { Y.to('beak', 0); }); }); },
    spin: function () { var b = base(), d = sign(); run(1400, function () { pose({ happy: 1, beak: 0.3 }); Y.to('yaw', b.yaw + d * 2 * Math.PI, 110, 0.9); hopUp(16, 520); call('trill'); if (Math.random() < 0.5) say(pick('spin'), 1300, 16); }); },
    flutter: function () { run(1100, function () { pose({ wingL: 1.2, wingR: 1.2, wtL: 0, wtR: 0, squash: 1.08, wide: 1.15 }); flap(900, 1.0, 9); hopUp(22, 650); call('tweet'); if (Math.random() < 0.5) say('噗噗噗～', 1000, 22); }); },
    giggle: function () { run(1400, function () { pose({ happy: 1, blush: 1 }); wobble('beak', 0.25, 7, 1.2, true); wobble('roll', 0.1, 3.5, 1.2); call('trill'); say(pick('giggle'), 1400); }); },
    ask: function () { run(1500, function () { pose({ hr: base().hr + sign() * 0.45, wide: 1.2, hp: base().hp - 0.08 }); call('ask'); say(pick('ask'), 1400); }); },
    tail: function () { if (stop.style === 'ledge') { REACT.call(); return; } ACT.tailshow(); call('chirp'); },
    wave: function () { ACT.wave(); call('peep'); say(pick('hello'), 1500); },
    nip: function () { // 往你的手指啄兩下
      run(1000, function () {
        var b = base();
        call('chirp');
        [0, 300].forEach(function (t) { later(t, function () { Y.to('lean', b.lean + 0.3, 700, 0.6); Y.to('hp', b.hp + 0.5, 900, 0.6); }); later(t + 150, function () { Y.to('hp', b.hp, 700, 0.7); Y.to('lean', b.lean, 500, 0.8); }); });
        later(450, function () { fx('bang', -10); say(pick('nip'), 1200); });
      });
    },
    love: function () { run(1600, function () { pose({ happy: 1, blush: 1, hp: base().hp - 0.05 }); fx('heart', 8); later(400, function () { fx('heart', 30); }); call('peep'); say(pick('love'), 1500); }); },
    tour: function () { ACT.wave(); call('peep'); tour(pick(tourDue() ? 'tour' : 'again')); },
    peekhide: function () { run(1900, function () { pose(assign(Y.REST, { yaw: 0, hy: 0, hr: 0, hp: 0.12, wfL: 2.3, wfR: 2.3, wingL: -0.75, wingR: -0.75, wtL: 1.2, wtR: 1.2, happy: 1, blush: 1 })); call('peep'); say(pick('peekhide'), 1500); later(1200, function () { pose({ wfL: 1.1, wtL: 0.5, hr: 0.2 }); }); }); }, // 轉過來用翅膀遮眼睛（東西先放下），再偷看
    bow: function () { run(1700, function () { pose({ lean: 0.55, hp: 0.5, wingL: 0.05, wingR: 0.05 }); call('chirp'); later(750, function () { settle(); say(pick('bow'), 1400); }); }); }, // 鞠躬
    stare: function () { run(2000, function () { pose({ yaw: 0, hy: 0, hr: 0, wide: 1.35, hp: -0.05 }); say(pick('stare'), 1700); later(1100, blink); }); }, // 轉過來盯著你
    tumble: function () { // 站在小小的按鈕上被戳：站不穩掉下去（和丟出去同一套物理，落在下面的方塊或分頁列上）
      var r = el.getBoundingClientRect(), k = r.width / SIZE, x0 = r.left - Y.feet[0] * (1 - k), y0 = r.top - Y.feet[1] * (1 - k), fy = y0 + Y.feet[1];
      cancel(); hush(); quiet();
      mode = 'drag'; busy++;
      lift(x0, y0, true);
      el.style.transformOrigin = '50% 60%';
      pose(assign(Y.REST, { wide: 1.35, beak: 0.4, wingL: 1.3, wingR: 1.3, wtL: 0, wtR: 0, legL: 0.6, legR: 0.6 }));
      flap(3000, 1.0, 10);
      say(pick('tumble'), 1200, 0, 0);
      call('squeak');
      D = { on: 2, x: x0, y: y0, x0: x0, y0: y0, vx: sign() * (60 + Math.random() * 80), vy: -180, a: 0, va: 0, spin: 0, t: performance.now(), n: 0, hard: false };
      D.plat = boxes().filter(function (b) { return b.top > fy + 6; });
      D.g = ground(); D.top = edges()[0];
      D.raf = requestAnimationFrame(phys);
    }, // 要不要帶你逛一圈（新手教學）
    fact: function () { run(2800, function () { pose({ hp: base().hp - 0.06 }); wobble('hp', 0.1, 2.5, 0.8, true); call('tweet'); say(pick('fact'), 3400); }); },
    call: function () { kwak(pick('call')); },
    huff: function () { run(1400, function () { pose({ blink: 0.5, hp: base().hp - 0.18, hr: base().hr - 0.15, squash: 0.92, blush: 0.2 }); wobble('roll', 0.07, 9, 0.5); fx('bang'); call('kwak', 1); say(pick('grump'), 1500); }); }, // 瞇眼、抬下巴、蓬起來
    snub: function () { // 轉過身不理你，過一下才回頭
      run(2100, function () {
        var b = base(), d = b.yaw < 0 ? 1 : -1;
        Y.to('yaw', b.yaw + d * 2.3, 120, 0.8); pose({ hp: -0.22, blink: 0.5 }); call('chirp'); say(pick('snub'), 1600);
        later(1500, function () { Y.to('yaw', b.yaw, 120, 0.8); Y.to('hy', b.hy + d * 0.5); });
      });
    },
    stomp: function () { // 跺腳（探頭時拍邊）
      run(1500, function () {
        var b = base(), k = stop.style === 'ledge' ? 'wfR' : 'legR', up = k === 'legR' ? -0.5 : b.wfR + 0.6;
        pose({ blink: 0.55, hp: b.hp - 0.12 }); call('kwak', 1); say(pick('grump'), 1500);
        [0, 380].forEach(function (t) { later(t, function () { Y.to(k, up); Y.to('squash', 1.05); }); later(t + 170, function () { Y.to(k, b[k], 900, 0.6); Y.to('squash', 0.9); }); });
      });
    }
  };
  function bonk() { // 連點：縮一下、叫一聲
    busy++;
    pose({ squash: 0.82, wide: 1.25, hp: base().hp + 0.12 });
    call(Math.random() < 0.5 ? 'squeak' : 'chirp');
    later(120, function () { Y.to('squash', 1.06); });
    later(320, function () { busy = Math.max(0, busy - 1); settle(); });
  }
  function warn() { // 瞇眼、張嘴、氣得拍翅膀跳腳：「再戳我就飛走了」，接下來 12 秒內再戳就真的飛走
    warnT = Date.now(); holdT = warnT + 1700;
    run(1800, function () { pose({ blink: 0.5, beak: 0.35, wingL: 1.0, wingR: 1.0, wtL: 0, wtR: 0, hp: base().hp - 0.15, squash: 0.9, blush: 0.2 }); flap(1000, 0.5, 10); hopUp(8, 300); fx('bang'); call('kwak', 2); say(pick('warn'), 2400); later(500, function () { Y.to('beak', 0); }); });
  }
  function poke() {
    if (Date.now() < skipT) return; // 剛放開（撫摸、拖曳）的那一下不算
    touch();
    var now = Date.now(), quick = pokes.length && now - pokes[pokes.length - 1] < 550, v;
    pokes = pokes.filter(function (t) { return now - t < 1600; });
    pokes.push(now);
    lastAct = now;
    if (mode === 'peek') { duck(); return; }
    if (mode === 'sleep') { wake(); return; }
    if (mode === 'think') { say(pick('busy'), 1500, 0); call('chirp'); return; }
    if (mode === 'pop' || mode === 'reveal') { if (!busy) { jump(pick(mode === 'pop' ? 'popPoke' : 'reveal'), 16); call('chirp'); } return; } // 彈窗、揭曉裡：只開心地跳一下（不拖、不飛走）
    if (mode !== 'idle' || fly()) return;
    v = annoy(1);
    if (warnT && now - warnT < 12000) { flyAway(); return; }
    if (now < holdT) return; // 頭暈、警告演完之前不打斷
    if (busy) { cancel(); settle(); } // 打斷待機的小動作，馬上回應
    if (pokes.length >= 5 && v < 5) { pokes = []; holdT = now + 1500; (Math.random() < 0.6 ? dizzy : shy)(); return; }
    if (v >= 5) { warn(); return; }
    if (quick) { bonk(); return; }
    react(v >= 3.5 ? GRUMP : assign(POKE, stop && stop.name === 'home' && window.RiverEyeGuide ? { tour: 0.6 } : null, stop && stop.temp && (stop.scale || 1) < 0.9 && !reduce.matches ? { tumble: 2.5 } : null)); // 站在小小的按鈕上：戳了可能會掉下去
  }

  /* ---------- 飛走、偷看、回來 ---------- */
  function flyAway() {
    var r = shown(), side;
    if (!r) return;
    cancel(); hush(); quiet();
    warnT = holdT = irk = 0; pokes = [];
    mode = 'away'; busy++;
    side = r.left + r.width / 2 < innerWidth / 2 ? -1 : 1; // 往近的那一邊飛
    say(pick('bye'), 1200, 0);
    call('kwak', 3);
    pose(assign(base(), { squash: 0.72, yaw: side * 1.1, wide: 1.25, happy: 0, calm: 0, wingL: 0.9, wingR: 0.9, wtL: 0, wtR: 0 }));
    later(280, function () {
      var q = el.getBoundingClientRect(), tx = side > 0 ? innerWidth + 30 - q.left : -q.right - 30, ty = -q.bottom - 40, kf = [], i, t;
      fx('feather', 4); fx('feather', 30); // 掉下兩根羽毛
      lift(q.left, q.top);
      el.style.transformOrigin = '50% 60%';
      for (i = 0; i <= 20; i++) { t = i / 20; kf.push({ transform: 'translate(' + (tx * Math.pow(t, 1.8)).toFixed(1) + 'px,' + (ty * Math.pow(t, 1.15) + 10 * Math.sin(t * Math.PI * 5) * (1 - t)).toFixed(1) + 'px) rotate(' + (side * 14 * t).toFixed(1) + 'deg)' }); }
      pose({ squash: 1.08, lean: 0.5, legL: 0.9, legR: 0.9, hp: -0.15 });
      flap(1150, 1.3, 9);
      anim = reduce.matches ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300 }) : el.animate(kf, { duration: 1150, easing: 'linear' });
      anim.onfinish = function () { anim = null; el.hidden = true; busy = 0; Y.clear(); later(4500 + Math.random() * 4500, comeBack); };
    });
  }
  function comeBack() { // 從畫面外飛回來（有時先在畫面邊偷看）；回到「現在」的畫面，飛走時換了分頁也一樣
    if (mode !== 'away') return;
    var s = STOPS[view], side = sign();
    if (s && find(s.sel, rootOf(s)) && !reduce.matches && Math.random() < 0.4) { peek(); return; }
    home({ left: side > 0 ? innerWidth + 20 : -SIZE - 20, top: 30 + Math.random() * innerHeight * 0.3, off: true, way: Math.random() < 0.5 ? 'fly' : 'glide' }, 'back');
  }
  function peek() {
    var side = sign(), x = side < 0 ? -SIZE * 0.42 : innerWidth - SIZE * 0.58, y = Math.round(innerHeight * (0.3 + Math.random() * 0.3));
    mode = 'peek';
    el.hidden = false;
    lift(x, y, true);
    Y.clear();
    pose(assign(Y.REST, { yaw: -side * 0.65, hy: -side * 0.3, hr: side * 0.25, wide: 1.2, blush: 0.9, wingL: 0.4, wingR: 0.4 }));
    anim = el.animate([{ transform: 'translateX(' + side * 60 + 'px)' }, { transform: 'none' }], { duration: 450, easing: 'cubic-bezier(.2,.8,.3,1)' });
    anim.onfinish = function () { anim = null; if (mode === 'peek') say(pick('peek'), 1800, 0, -side); };
    later(2400, function () { if (mode === 'peek') { hush(); home(el.getBoundingClientRect(), 'back'); } });
  }
  function duck() { // 偷看被戳到：縮回去，等一下再來
    var side = parseFloat(el.style.left) < innerWidth / 2 ? -1 : 1;
    cancel();
    mode = 'away';
    call('squeak');
    say(pick('duck'), 900, 0, -side);
    anim = el.animate([{ transform: 'none' }, { transform: 'translateX(' + side * 70 + 'px)' }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
    anim.onfinish = function () { var x = anim; anim = null; el.hidden = true; x.cancel(); later(2500 + Math.random() * 2000, comeBack); };
  }

  /* ---------- 抓起來、丟出去 ----------
   * 滑鼠按住拖動、手指長按（開始撫摸）後拖動就抓起來：吊在手指下晃、腳亂踢；放開會拍著翅膀掉下去（丟得快會翻滾、頭暈），
   * 落在分頁列上，再走回停點。手指長按後 touchmove 要擋掉，頁面才不會跟著捲。 */
  function grab(e) {
    var air = Boolean(D && D.on === 2), r, a = 0, t0; // air：接住正在掉、正在彈的秧仔（從現在的角度擺回來）
    if (!air && (mode !== 'idle' && mode !== 'pet' && mode !== 'sleep' || fly())) return;
    if (air) { r = { left: D.x, top: D.y }; a = ((D.a % 360) + 540) % 360 - 180; } else r = el.getBoundingClientRect();
    clearTimeout(pressT);
    if (petting) { petting = drowsy = false; clearInterval(heartT); }
    touch();
    cancel(); hush(); quiet();
    mode = 'drag'; busy++;
    D = { id: hold.id, on: 1, x: r.left, y: r.top, x0: r.left, y0: r.top, ox: e.clientX - r.left, oy: e.clientY - r.top, px: e.clientX, py: e.clientY, vx: 0, vy: 0, a: a, va: 0, spin: 0, t: performance.now(), air: air, flips: [] };
    hold = null;
    skipT = Date.now() + 1e6;
    lift(r.left, r.top, true);
    el.style.transformOrigin = D.ox + 'px ' + D.oy + 'px';
    el.classList.add('is-held');
    pose(assign(Y.REST, { yaw: (stop && stop.face || 0) * 0.6, wide: 1.3, beak: 0.35, squash: 1.1, wingL: 1.1, wingR: 1.1, wtL: 0, wtR: 0, hp: -0.12, blush: 0.9 }));
    t0 = performance.now();
    Y.drive(function (now) { if (mode !== 'drag' || !D || D.on !== 1) return false; var t = (now - t0) / 1000; Y.off.legL += 0.35 + 0.35 * Math.sin(t * 11); Y.off.legR += 0.35 - 0.35 * Math.sin(t * 11); Y.off.wingL += 0.3 * Math.sin(t * 17); Y.off.wingR += 0.3 * Math.sin(t * 17 + 1); });
    call(air ? 'peep' : 'squeak');
    say(pick(air ? 'catch' : 'drag'), 0, 0, 0);
    ['pointermove', 'pointerup', 'pointercancel'].forEach(function (k) { document.addEventListener(k, dragEv, true); });
    D.raf = requestAnimationFrame(phys);
  }
  function unhold() { ['pointermove', 'pointerup', 'pointercancel'].forEach(function (k) { document.removeEventListener(k, dragEv, true); }); }
  function dragEv(e) {
    if (!D || D.on !== 1 || e.pointerId !== D.id) return;
    if (e.type === 'pointermove') { D.px = e.clientX; D.py = e.clientY; } else drop();
  }
  function ground() { // 落在分頁列（或它上面的安裝提示）的上緣；桌機沒有就落在視窗底
    var g = innerHeight - 4;
    document.querySelectorAll('#siteNav, .install-bar').forEach(function (n) { var r = n.offsetHeight ? n.getBoundingClientRect() : null; if (r && r.top > innerHeight / 2) g = Math.min(g, r.top + 6); });
    return g;
  }
  function phys(now) {
    if (!D) return;
    var dt = clamp((now - D.t) / 1000, 0.001, 0.034), nx, ny, ta, g, sx, sy;
    D.t = now;
    if (D.on === 1) { // 抓著：跟著手指，身體像鐘擺一樣落後擺動
      nx = D.px - D.ox; ny = D.py - D.oy;
      D.vx = D.vx * 0.7 + (nx - D.x) / dt * 0.3; D.vy = D.vy * 0.7 + (ny - D.y) / dt * 0.3;
      D.x = nx; D.y = ny;
      ta = clamp(D.vx * 0.025, -35, 35);
      D.va += ((ta - D.a) * 160 - D.va * 12) * dt; D.a += D.va * dt;
      if (!D.dz) { // 抓著用力來回搖：頭暈（放下來也暈）
        sx = D.vx > 300 ? 1 : D.vx < -300 ? -1 : 0; sy = D.vy > 300 ? 1 : D.vy < -300 ? -1 : 0;
        if (sx && sx !== D.sx) { if (D.sx) D.flips.push(now); D.sx = sx; }
        if (sy && sy !== D.sy) { if (D.sy) D.flips.push(now); D.sy = sy; }
        D.flips = D.flips.filter(function (t) { return now - t < 1400; });
        if (D.flips.length >= 5) { D.dz = true; say(pick('shaken'), 0, 0, 0); Y.to('blink', 0.45); call('warble'); }
      }
    } else { // 放開：重力輕一點、有空氣阻力；只有畫面的四邊會彈（兩邊、頂列下緣、分頁列上緣像彈簧床）；輕輕放下的才會落在下面的方塊上
      var f0 = D.y + Y.feet[1], f1, cx, p = null, i, q, top = D.top;
      D.vy += 1450 * dt;
      if (D.vy > 1100) D.vy -= (D.vy - 1100) * Math.min(1, 4 * dt);
      D.vx *= Math.pow(0.6, dt);
      D.x += D.vx * dt; D.y += D.vy * dt;
      if (D.x < -20) { D.x = -20; D.vx = Math.abs(D.vx) * 0.75; boing(0.3); }
      if (D.x > innerWidth - SIZE + 20) { D.x = innerWidth - SIZE + 20; D.vx = -Math.abs(D.vx) * 0.75; boing(0.3); }
      if (D.y + Y.head < top && D.vy < 0) { D.y = top - Y.head; D.vy = Math.abs(D.vy) * 0.6; boing(0.3); }
      if (Math.abs(D.spin) > 40) { D.a += D.spin * dt; D.spin *= Math.pow(0.3, dt); }
      else { g = Math.round(D.a / 360) * 360; D.va += ((g - D.a) * 90 - D.va * 10) * dt; D.a += D.va * dt; }
      f1 = D.y + Y.feet[1]; cx = D.x + Y.feet[0];
      if (D.vy > 0) for (i = 0; i < D.plat.length; i++) { q = D.plat[i]; if (f0 <= q.top + 1 && f1 >= q.top && cx >= q.left + 10 && cx <= q.right - 10 && (!p || q.top < p.top)) p = q; }
      if (p) { D.y = p.top - Y.feet[1]; el.style.top = D.y + 'px'; land(p); return; } // 輕輕放下：站上方塊
      if (f1 >= D.g) { // 分頁列：像彈簧床一樣彈幾下
        D.y = D.g - Y.feet[1];
        if (D.vy > 140 && D.n < 8) { D.vy = -D.vy * 0.62; D.vx *= 0.85; D.spin *= 0.6; D.n++; boing(D.vy < -200 ? 1 : 0.5); }
        else { el.style.top = D.y + 'px'; land(null); return; }
      }
    }
    el.style.left = D.x.toFixed(1) + 'px';
    el.style.top = D.y.toFixed(1) + 'px';
    el.style.rotate = D.a.toFixed(1) + 'deg';
    if (bubble.classList.contains('is-on')) sayAt();
    D.raf = requestAnimationFrame(phys);
  }
  function boing(k) { // 撞到：壓扁再彈開，前兩下叫一聲
    Y.to('squash', 1 - 0.3 * k, 900, 0.35);
    setTimeout(function () { if (Y && D) Y.to('squash', 1 + 0.12 * k, 500, 0.4); }, 70);
    if (k === 1 && D.n <= 2) call(D.n === 1 ? 'peep' : 'chirp');
  }
  function drop() {
    var speed = Math.sqrt(D.vx * D.vx + D.vy * D.vy);
    unhold();
    hush();
    skipT = Date.now() + 400;
    el.classList.remove('is-held');
    if (reduce.matches || (!D.air && !D.dz && Math.abs(D.x - D.x0) + Math.abs(D.y - D.y0) < 40)) { cancelAnimationFrame(D.raf); D = null; el.style.rotate = ''; home(el.getBoundingClientRect(), null); return; } // 沒拖多遠：直接回去（空中接住的放開就繼續掉）
    D.on = 2;
    D.plat = speed < 320 ? boxes() : []; // 用丟的不會卡在方塊上（只在四邊彈）；輕輕放下才站上下面的方塊
    D.g = ground();
    D.top = edges()[0];
    D.n = 0;
    D.vx = clamp(D.vx, -2500, 2500); D.vy = clamp(D.vy, -2500, 2500);
    D.spin = speed > 1300 ? (D.vx >= 0 ? 1 : -1) * Math.min(1100, speed * 0.6) : 0;
    D.hard = speed > 1300 || D.dz; // 丟得快、被搖暈：落地頭暈
    Y.clear();
    pose({ wingL: 1.3, wingR: 1.3, wtL: 0, wtR: 0, legL: 0.5, legR: 0.5, beak: 0, wide: 1.2 });
    flap(8000, 1.0, 9);
    if (D.hard) call('warble');
  }
  function land(p) { // 停在 p（方塊的上緣；null＝分頁列）
    var hard = D.hard, cx = D.x + Y.feet[0], s = p && p.n && p.n.isConnected ? perch(p.n, cx) : null;
    cancelAnimationFrame(D.raf);
    D = null;
    el.style.rotate = '';
    Y.clear();
    if (s) { attach(s, p.n); grow(s); s.until = Date.now() + (hard ? 11000 : 8000); } // 就站在那裡、跟著內容捲動；擋到東西的話過一陣子再走
    pose(assign(Y.REST, { yaw: s ? s.face : sign() * 0.65, squash: 0.7 }));
    later(100, function () { Y.to('squash', 1); });
    if (hard) {
      say(pick('dizzy'), 1600, 0, 0);
      Y.to('blink', 0.45);
      var t0 = performance.now();
      Y.drive(function (now) { var t = (now - t0) / 1000, d = 1 - t / 1.3; if (t > 1.3) return false; Y.off.hr += 0.42 * Math.sin(t * 13) * d; Y.off.hy += 0.35 * Math.sin(t * 8) * d; Y.off.roll += 0.12 * Math.sin(t * 9) * d; });
    } else { say(pick('land'), 1300, 0, 0); call('chirp'); }
    if (s) later(hard ? 1700 : 1150, function () { busy = 0; mode = 'idle'; settle(); });
    else later(hard ? 2400 : 2600, function () { hush(); rest(el.getBoundingClientRect()); }); // 分頁列上待一下，再找不擋東西的地方
  }

  /* ---------- 長按撫摸 ---------- */
  function petStart() { // 閉眼開心、臉紅、冒愛心；摸久了會想睡
    if (!Y || !hold || mode !== 'idle' || fly()) return;
    if (busy) cancel();
    touch();
    var mad = annoy(0) >= 2.5 || Date.now() - warnT < 12000; // 剛被戳到不耐煩、警告過：摸一摸就消氣
    petting = true; drowsy = false; petT = Date.now();
    mode = 'pet';
    hush();
    settle();
    wobble('hr', 0.14, 0.9, 30);
    fx('heart');
    call('peep');
    if (mad) { irk = 0; warnT = holdT = 0; say(pick('forgive'), 2000); }
    heartT = setInterval(function () {
      fx('heart', 4 + Math.random() * 30);
      if (!drowsy && Date.now() - petT > 3500) { drowsy = true; pose({ calm: 1, happy: 0 }); say(pick('drowsy'), 2000); call('coo'); }
    }, 450);
  }
  function petEnd() {
    clearTimeout(pressT);
    if (!petting) return;
    petting = drowsy = false;
    clearInterval(heartT);
    skipT = Date.now() + 400;
    mode = 'idle';
    Y.clear();
    settle();
    say(pick('pet'), 1600);
    call('chirp');
  }

  /* ---------- 其他反應 ---------- */
  function nod() {
    pose({ happy: 1 });
    wobble('hp', 0.24, 2.8, 0.72, true);
    later(760, settle);
  }
  function lookAt(x, y) {
    var r = shown();
    if (!r || busy || mode === 'sleep' || mode === 'pet' || mode === 'peek') return;
    var b = base(), dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height * 0.3);
    pose({ hy: b.hy + clamp(dx / 150, -0.8, 0.8), hp: b.hp + clamp(dy / 240, -0.35, 0.45), yaw: b.yaw + clamp(dx / 700, -0.3, 0.3) });
    clearTimeout(lookT);
    lookT = setTimeout(function () { if (Y && !busy && (mode === 'idle' || mode === 'think')) { var c = base(); pose({ hy: c.hy, hp: c.hp, yaw: c.yaw }); } }, 1500);
  }
  function whoa() { // 頁面捲得很快：抓緊、搖晃
    var now = Date.now();
    if (!Y || mode !== 'idle' || busy || now - whoaT < 7000 || reduce.matches || !shown()) return;
    whoaT = now;
    run(1200, function () { pose({ wide: 1.3, beak: 0.3, wingL: 1.0, wingR: 1.0, wtL: 0, wtR: 0 }); wobble('roll', 0.14, 4, 1.0); if (Math.random() < 0.5) say(pick('scroll'), 1400); });
  }
  function notice() { // 滑鼠移到牠身上：歪頭、害羞，偶爾問一句
    var now = Date.now(), r = Math.random();
    if (!Y || mode !== 'idle' || busy || now - hoverT < 9000) return;
    hoverT = now;
    if (r < 0.35) run(900, function () { pose({ hr: base().hr + sign() * 0.25, wide: 1.15 }); later(300, blink); });
    else if (r < 0.55) run(1200, function () { pose({ happy: 1, blush: 1 }); });
    else if (r < 0.7) say(pick('hover'), 1300);
  }
  function heed() { if (!Y || mode !== 'idle' || fly() || offerCb || !shown()) return false; if (busy) { cancel(); settle(); } return true; } // 回應使用者做的事：和戳一樣打斷待機的小動作（待機動作一個接一個，等牠閒下來就錯過了）
  function dwell() { var now = Date.now(); if (now - dwellAt > 20000 && hitEl && hitEl.matches(':hover') && heed()) { dwellAt = now; ACT.nibble(); } } // 游標停在牠身上不動：啄啄看
  function rub(x) { // 滑鼠在牠身上來回磨：搔癢（一秒內來回五次）
    var d = x - rubX, s = d > 2 ? 1 : d < -2 ? -1 : 0, now = Date.now();
    rubX = x;
    if (!s || s === rubD) return;
    rubD = s;
    rubs = rubs.filter(function (t) { return now - t < 1000; });
    rubs.push(now);
    if (rubs.length < 5 || mode !== 'idle' || fly()) return;
    rubs = []; lastAct = now; clearTimeout(dwellT);
    if (busy) { cancel(); settle(); } // 和戳一樣：打斷待機的小動作
    run(1600, function () { pose({ happy: 1, blush: 1, beak: 0.3 }); wobble('roll', 0.14, 4, 1.4); wobble('beak', 0.25, 7, 1.4, true); fx('heart'); say(pick('tickle'), 1500); });
  }
  function bump(e) { // 按到牠站的那個方塊（按鈕、卡片、分頁列）、離牠不遠：腳底一震，被彈起來
    var r, now = Date.now();
    if (!anchor || !stop || stop.style === 'ledge' || stop.say || stop.z || now - bumpT < 2500 || reduce.matches || !anchor.contains(e.target)) return false;
    r = el.getBoundingClientRect();
    if (Math.abs(e.clientX - (r.left + r.width / 2)) > 150 || !heed()) return false;
    bumpT = reactT = now; // 同一下也可能打開常見問題的題目：只算一個反應，不然被「看過去、點頭」蓋掉
    run(950, function () {
      pose({ wide: 1.3, beak: 0.35, wingL: 1.0, wingR: 1.0, wtL: 0, wtR: 0, squash: 0.8 });
      later(60, function () { Y.to('squash', 1.12); });
      hopUp(24, 500);
      if (Math.random() < 0.5) say(pick('bump'), 1200, 24);
      later(520, function () { pose({ beak: 0, squash: 0.85 }); later(90, function () { Y.to('squash', 1); }); });
    });
    return true;
  }
  function motion(e) { // 搖手機（超過約 2.2g、1.2 秒內三下）：秧仔站不穩
    var g = e.accelerationIncludingGravity, now;
    if (!g || g.x == null || g.x * g.x + g.y * g.y + g.z * g.z < 484) return;
    now = Date.now();
    if (now - (shakes[shakes.length - 1] || 0) < 120) return;
    shakes = shakes.filter(function (t) { return now - t < 1200; });
    shakes.push(now);
    if (shakes.length >= 3 && now - shakeT > 6000) { shakeT = now; shakes = []; quake(); }
  }
  function quake() { // 小按鈕上的掉下去，其他的拍翅膀晃、眼睛轉圈
    lastAct = Date.now();
    if (!Y || !shown() || fly() || reduce.matches) return;
    if (mode === 'sleep') { wake(); return; }
    if (mode !== 'idle') return;
    if (busy) { cancel(); settle(); }
    if (stop && stop.temp && !stop.dock && scale() < 0.9) { REACT.tumble(); return; }
    run(1800, function () {
      pose({ wide: 1.35, beak: 0.35, wingL: 1.2, wingR: 1.2, wtL: 0, wtR: 0, squash: 0.92 });
      flap(900, 0.7, 10);
      wobble('roll', 0.22, 5, 1.2); wobble('hr', 0.3, 4, 1.2); wobble('lean', 0.12, 3, 1.2);
      hopUp(10, 300);
      say(pick('quake'), 1600);
      later(1300, function () { Y.to('blink', 0.45); later(400, function () { Y.to('blink', 1); }); });
    });
  }
  function lights() { // 剛換深淺色（使用者按的）：關燈打哈欠、開燈用翅膀遮眼睛
    if (Date.now() - lastAct > 3000 || reduce.matches || !heed()) return;
    reactT = Date.now();
    if (root.getAttribute('data-theme') === 'dark') run(2200, function () { pose({ wingL: 1.5, wingR: 1.5, wtL: 0, wtR: 0, beak: 0.55, calm: 1, squash: 1.1, hp: -0.2 }); later(900, function () { pose({ beak: 0 }); say(pick('lightsOff'), 1600); }); });
    else run(1800, function () { pose({ wfR: 2.3, wingR: -0.75, wtR: 1.2, hp: -0.15, blink: 0.4, beak: 0.2 }); say(pick('lightsOn'), 1600); });
  }
  function note() {
    if (!shown() || reduce.matches || lvl < 0.12) return;
    fx('note', 20 + Math.random() * 16);
  }
  function level() { // 麥克風的音量（時域 RMS，0–1）
    var a = ana && ana();
    if (!a) return 0;
    if (!buf || buf.length !== a.fftSize) buf = new Uint8Array(a.fftSize);
    a.getByteTimeDomainData(buf);
    var s = 0;
    for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; s += v * v; }
    return Math.min(1, Math.sqrt(s / buf.length) * 6);
  }
  function cheer() {
    if (!Y || !shown() || busy || (mode !== 'idle' && mode !== 'think' && mode !== 'sleep')) return;
    mode = 'idle';
    quiet();
    busy++;
    say(pick('sent'), 2000, reduce.matches ? 0 : 34);
    call('trill');
    pose({ squash: 0.78, happy: 1, beak: 0.5 });
    later(90, function () {
      pose({ squash: 1.15, wingL: 1.4, wingR: 1.4, wtL: 0, wtR: 0 });
      flap(950, 0.45, 7);
      fx('spark', -14); fx('spark', 44);
      if (!reduce.matches) {
        Y.to('yaw', base().yaw + 2 * Math.PI, 120, 0.9); // 開心轉一圈
        if (anim) anim.cancel();
        anim = el.animate([{ transform: 'none' }, { transform: 'translateY(-34px)', offset: 0.25 }, { transform: 'none', offset: 0.5 }, { transform: 'translateY(-20px)', offset: 0.75 }, { transform: 'none' }], { duration: 900, easing: 'ease-in-out' });
        anim.onfinish = function () { anim = null; };
      }
      later(450, function () { Y.to('squash', 0.84); later(80, function () { Y.to('squash', 1.12); }); });
      later(900, function () { var b = base(); pose({ squash: 0.8, wingL: b.wingL, wingR: b.wingR, beak: 0 }); later(90, function () { Y.to('squash', b.squash); }); });
      later(1300, function () { settle(); busy = Math.max(0, busy - 1); });
    });
  }
  function think(on, tool) { // 問問河回答中：tool 是正在用的工具，秧仔手上拿對應的東西（查物種拿望遠鏡、查地點攤地圖、看畫面拿相機…）
    if (!Y || (mode !== 'idle' && mode !== 'think' && mode !== 'pet')) return;
    var g = TOOL[tool] || 'laptop', desk = stop === STOPS.chat && stop.style === 'ledge';
    if (on && (mode !== 'think' || g !== gear)) {
      var first = mode !== 'think';
      if (mode === 'pet') petEnd();
      mode = 'think';
      gear = g;
      if (desk) { // 在問問河的輸入框後面：探出身來，打筆電或拿著東西
        rise = g === 'laptop' ? 20 : 30;
        el.style.translate = '0 ' + -rise + 'px';
        if (first) say(pick('think'), 1600, rise);
        else if (Date.now() - toolT > 3500) say(pick('tool-' + g, TOOLSAY[g]), 1400, rise);
        toolT = Date.now();
        if (first) Y.drive(function (now) { // 打字、寫字、拿著東西左右看
          if (mode !== 'think') return false;
          var t = now / 1000;
          if (gear === 'laptop') { Y.off.wfL += 0.14 * Math.max(0, Math.sin(t * 13)); Y.off.wfR += 0.14 * Math.max(0, Math.sin(t * 13 + 2.2)); }
          else if (gear === 'note') Y.off.wfR += 0.1 * Math.sin(t * 22);
          else Y.off.hy += 0.25 * Math.sin(t * 1.3);
          Y.off.hp += 0.03 * Math.sin(t * 2.1);
        });
      }
      if (!busy) settle();
    } else if (!on && mode === 'think') {
      mode = 'idle';
      gear = '';
      rise = 0;
      el.style.translate = '';
      if (!busy) {
        settle(); nod();
        var warned; try { warned = sessionStorage.getItem('rivereye-yz-ai'); sessionStorage.setItem('rivereye-yz-ai', '1'); } catch (_) { warned = 1; }
        if (desk && !warned) say(pick('aiwarn'), 3200); // 每一場第一則回答後提醒查證（原本輸入框下面那行字）
        else if (desk && Math.random() < 0.45) say(pick('done'), 1500);
      }
    }
  }

  /* ---------- 建立與事件 ---------- */
  function boot() {
    root.classList.toggle('yz-off', off()); // 關掉秧仔：2D 的秧仔（問問河的頭像、開場）也一起收起來
    if (Y || off()) return;
    var c = document.createElement('canvas');
    Y = rig(c, SIZE);
    if (!Y) { root.classList.add('no-yz'); var two = document.querySelector('.yz-stand'); if (two) two.remove(); return; } // 沒有 WebGL2：開場跳進來的 2D 秧仔也收掉
    el = document.createElement('div');
    el.className = 'yz';
    el.setAttribute('aria-hidden', 'true');
    el.hidden = true;
    hitEl = document.createElement('div');
    hitEl.className = 'yz-hit';
    el.append(c, hitEl);
    bubble = document.createElement('div');
    bubble.className = 'yz-say';
    bubble.setAttribute('aria-hidden', 'true');
    document.addEventListener('click', pickEv, true); // 泡泡與對話框裡的按鈕（好啊／下次吧、安裝／不用）
    Y.rim(dark());
    Y.onlost = function () { quit(); };
    hitEl.addEventListener('click', poke);
    hitEl.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      lastAct = Date.now();
      hold = { id: e.pointerId, mouse: e.pointerType === 'mouse', x: e.clientX, y: e.clientY };
      try { hitEl.setPointerCapture(e.pointerId); } catch (_) {} // 滑鼠一拖就離開小小的點擊區：先抓住指標
      clearTimeout(pressT); clearTimeout(dwellT);
      if (D && D.on === 2) { grab(e); return; } // 在空中（丟出去、跌下來）：一按就接住
      pressT = setTimeout(petStart, 450);
    });
    hitEl.addEventListener('pointermove', function (e) { // 滑鼠一拖就抓起來；手指要先長按（開始撫摸）再拖，不然是捲頁面；滑鼠沒按著來回磨是搔癢
      if (!hold && e.pointerType === 'mouse' && !e.buttons) { rub(e.clientX); return; }
      if (!hold || e.pointerId !== hold.id || D) return;
      if (!(e.buttons & 1)) { hold = null; return; }
      if ((hold.mouse || petting) && Math.abs(e.clientX - hold.x) + Math.abs(e.clientY - hold.y) > 8) grab(e);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) { hitEl.addEventListener(t, function () { clearTimeout(dwellT); if (!D) { hold = null; petEnd(); } }); });
    hitEl.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { notice(); clearTimeout(dwellT); dwellT = setTimeout(dwell, 1800); } });
    hitEl.addEventListener('touchmove', function (e) { if (petting || D) e.preventDefault(); }, { passive: false });
    hitEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    if (window.ResizeObserver) ro = new ResizeObserver(function () { soon(); });
    if (window.DeviceMotionEvent) addEventListener('devicemotion', motion); // 搖手機（iOS 沒在手勢裡問過權限就不會有事件，不另外問）
    lastAct = talkT = Date.now();
    napAt = nap();
    var two = document.querySelector('.yz-stand'), t;
    if (two) { // 開場跳進網站的 2D 秧仔：就在那裡變成 3D，再跳去今天要站的地方
      t = two.getBoundingClientRect();
      two.style.transformOrigin = '50% 90%';
      from = { left: t.left + t.width / 2 - Y.feet[0], top: t.top + t.height * 113 / 120 - Y.feet[1], width: SIZE, height: SIZE, off: true };
      two.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(1.3)' }], { duration: 220, easing: 'ease-out', fill: 'forwards' }).onfinish = function () { two.remove(); };
    }
    idle();
    if (!view) view = ['home', 'report', 'map', 'story', 'chat', 'faq', 'data', 'time', 'river', 'stats', 'mascot'].filter(function (n) { var v = document.getElementById(n + 'View'); return v && !v.hidden; })[0] || '';
    go(view);
  }
  function quit() {
    if (!Y) return;
    cancel();
    quiet();
    Y.lose();
    gen++;
    Y = null;
    mode = 'idle';
    if (el) el.remove();
    if (bubble) bubble.remove();
    if (ro) ro.disconnect();
    mo.disconnect();
    removeEventListener('devicemotion', motion);
    anchor = stop = waiting = watched = null;
  }

  new MutationObserver(function () { if (Y) { Y.rim(dark()); lights(); } }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('pointerdown', function (e) {
    lastAct = Date.now();
    if (!Y || (e.target.closest && e.target.closest('.yz-hit'))) return;
    if (mode === 'sleep') wake(); else if (!bump(e)) lookAt(e.clientX, e.clientY);
  }, true);
  document.addEventListener('input', function (e) { // 在問問河打字：看著你打；打到「秧仔」會應一聲
    var t = e.target, now = Date.now(), n, r;
    if (!t || t.id !== 'chatInput') return;
    n = (t.value.match(/秧仔/g) || []).length;
    if (n <= typed) typed = n;
    if (!Y || view !== 'chat' || (n <= typed && now - typeT < 2500) || !heed()) return;
    if (n > typed) { typed = n; run(1400, function () { pose({ wide: 1.25, happy: 1, hp: base().hp - 0.1 }); hopUp(14, 420); say(pick('named'), 1500, 14); }); return; }
    typeT = now;
    r = t.getBoundingClientRect();
    lookAt(r.left + Math.min(r.width - 16, 16 + t.value.length * 15), r.top + r.height / 2);
  }, true);
  if (window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches) { // 有滑鼠：頭跟著游標轉（靠近時才跟）
    document.addEventListener('pointermove', function (e) {
      mx = e.clientX; my = e.clientY;
      if (mt || !Y) return;
      mt = requestAnimationFrame(function () {
        mt = 0;
        var r = shown();
        if (!r || Math.abs(mx - r.left - r.width / 2) + Math.abs(my - r.top - r.height / 2) > 520) return;
        lastAct = Date.now();
        if (mode !== 'sleep') lookAt(mx, my);
      });
    }, { passive: true });
  }
  addEventListener('resize', function () { soon(); });
  function ready2() { return Date.now() - reactT > 4500 && heed(); } // 對使用者的操作反應：同一時間只一個，4.5 秒最多一次（放在條件的最後：會打斷待機動作）
  document.addEventListener('toggle', function (e) { // 常見問題打開一題：看過去、點頭
    var d = e.target, s = STOPS[view], r;
    if (!d.open || !d.matches || !d.matches('details') || !s || !rootOf(s) || !rootOf(s).contains(d) || !ready2()) return;
    reactT = Date.now();
    r = d.getBoundingClientRect();
    lookAt(r.left + 40, r.top + 18);
    if (Math.random() < 0.6) later(450, function () { nod(); say(pick('faq'), 1600); });
  }, true);
  document.addEventListener('click', function (e) { // 資料來源、統計、時光、河川名片：切換篩選或分頁，看一眼、有時說一句
    var b = e.target.closest && e.target.closest('button[aria-pressed], [role="tab"], [role="radio"], [role="menuitemradio"]'), s = STOPS[view];
    if (!b || !s || !s.free || !rootOf(s) || !rootOf(s).contains(b) || Math.random() > 0.4 || !ready2()) return;
    reactT = Date.now();
    later(300, function () { say(pick('filter'), 1400); hopUp(10, 380); });
  }, true);
  document.addEventListener('change', function (e) { // 記錄：勾了標籤、選了相片
    var t = e.target, lab;
    if (!t || !t.matches || view !== 'report') return;
    if (t.type === 'checkbox' && t.checked && t.closest('#reportView')) {
      lab = (t.closest('label') || {}).textContent;
      lab = lab && lab.trim().replace(/\s+/g, ' ');
      if (!lab || lab.length > 8 || Math.random() > 0.5 || !ready2()) return;
      reactT = Date.now();
      nod(); say(pick('tagged').replace(/\{t\}/g, lab), 1500);
    } else if (t.type === 'file' && t.files && t.files.length && /image/.test(t.accept || '')) {
      reactT = 0;
      setTimeout(function () { if (ready2()) { reactT = Date.now(); say(pick('snapPhoto'), 1800); fx('spark', 10); } }, 1800);
    }
  }, true);
  ['keydown', 'wheel'].forEach(function (t) { addEventListener(t, function () { lastAct = Date.now(); }, { passive: true, capture: true }); }); // 打字也算有人在
  var sy = 0, st = 0, se = null;
  addEventListener('scroll', function (e) { // 捲動也算有人在；捲得很快秧仔會晃
    var t = e.target === document ? document.scrollingElement : e.target, now = performance.now(), y;
    lastAct = Date.now();
    if (!Y || !t || t.scrollTop == null) return;
    y = t.scrollTop;
    trail();
    clearTimeout(scrollT);
    scrollT = setTimeout(landHere, 240);
    if (t === se && now - st < 120 && Math.abs(y - sy) / Math.max(1, now - st) > 4) whoa();
    se = t; sy = y; st = now;
  }, { passive: true, capture: true });
  document.addEventListener('visibilitychange', function () { // 離開一陣子回來：跳起來歡迎
    if (document.hidden) { hidAt = Date.now(); return; }
    if (!hidAt || Date.now() - hidAt < 90000) return;
    hidAt = 0;
    setTimeout(function () { if (Y && mode === 'idle' && !busy && shown()) jump(pick('welcome'), 20); }, 700);
  });

  // 開場還在播就等它落地，再等頁面閒下來
  function ready() { (window.requestIdleCallback || function (f) { setTimeout(f, 300); })(boot, { timeout: 1500 }); }
  if (root.classList.contains('has-splash')) {
    var so = new MutationObserver(function () { if (!root.classList.contains('has-splash')) { so.disconnect(); ready(); } });
    so.observe(root, { attributes: true, attributeFilter: ['class'] });
  } else ready();

  window.RiverEyeMascot = {
    rig: rig,
    leave: function (keep) { var r = Y && mode !== 'listen' && mode !== 'away' ? shown() : null; if (r || !keep) from = r; }, // keep：秧仔不在畫面上就留著之前記的（換頁時 app.js 已經記過）
    view: function (name) { view = name; if (Y && mode !== 'listen' && mode !== 'pop' && mode !== 'reveal') go(name); },
    listen: function (dlg, analyser) {
      if (!Y) return;
      if (dlg) {
        var a = find(LISTEN.sel, dlg);
        if (!a) return;
        if (mode === 'pet') petEnd();
        cancel(); hush(); quiet();
        mode = 'listen'; ana = analyser; lvl = 0; rise = 0; dlgNow = dlg;
        el.style.translate = '';
        Y.rim(true);
        el.hidden = false;
        attach(LISTEN, a);
        settle();
        appear(LISTEN);
        Y.drive(function (now) {
          if (mode !== 'listen') return false;
          var t = now / 1000, beat = Math.sin(t * Math.PI * 2 * 1.6);
          lvl = lvl * 0.85 + level() * 0.15;
          Y.off.hp += 0.14 * lvl * Math.max(0, beat);
          Y.off.hr += 0.06 * Math.sin(t * Math.PI * 1.6);
          Y.off.squash += 0.03 * lvl * beat;
        });
        noteT = setInterval(note, 1400);
        return;
      }
      if (mode !== 'listen') return;
      quiet();
      mode = 'idle'; ana = null; dlgNow = null;
      Y.rim(dark());
      go(view);
    },
    found: function (name, fun, fresh) { // 聽到新的物種：睜大眼睛跳一下，喊出名字；fun：這種的小知識（species-fun.json），喊完接著說；fresh：圖鑑裡還沒有（collect.js）
      if (!Y || mode !== 'listen' || busy) return;
      run(1800, function () { pose({ calm: 0, wide: 1.35, beak: 0.4 }); hopUp(14); flap(500, 0.6, 8); fx('bang'); if (name) say(fresh ? pick('fresh').replace(/\{t\}/g, name) : '是' + name + '！', fresh ? 2400 : 2000, 14); });
      if (fun) setTimeout(function () { if (mode === 'listen' && !busy) say(fun, 5200); }, 2100);
    },
    cheer: function (sent) { // 送出後畫面才換回來：等停點重新出現；剛記錄完問要不要把我加到主畫面，不問的話（送出第二則之後）問一次要不要給建議。sent：真的送出（記錄頁、問問河的草稿），新手教學完成不算
      if (sent === true) try { var o = JSON.parse(localStorage.getItem(FB) || '{}') || {}; o.n = (o.n || 0) + 1; localStorage.setItem(FB, JSON.stringify(o)); } catch (_) {}
      cheerAt = Date.now();
      setTimeout(cheer, 120);
      setTimeout(function () { if (!Y) return; if (gained) { sayGain(); return; } if (!askInstall()) askFeedback(); }, 3400); // 收進圖鑑的先說，安裝與意見下次再問
    },
    collect: function (names) { // collect.js：送出後這次收進圖鑑的；還在說「記下來了」就排在下一句，不然馬上說。說不了回 false（卡片上已經有）
      if (!Y || !names || !names.length) return false;
      var t = pick('collect').replace(/\{t\}/g, names.slice(0, 3).join('、') + (names.length > 3 ? '…' : ''));
      if (Date.now() - cheerAt < 3300) { gained = t; return true; }
      gained = t;
      return sayGain();
    },
    dex: function (kind, t) { // dex.js、dex-reveal.js、dex-tour.js：圖鑑說一句。new 多了幾個章、miss 這條河還有幾種、empty 空的、some 收了幾樣、pack 還沒拆的包、
      // set 集滿小套、badge 拿到紀念章、team 接力、coop 合作、no 鉛筆章說不是、tour 第一次來（接著自動演示）、how 提醒有演示、gift 見面禮、goal 下一個目標；
      // 不在畫面上、在忙回 false（呼叫端有自己的退路）
      var k = { new: 'dexNew', miss: 'dexMiss', empty: 'dexEmpty', some: 'dexSome', pack: 'dexPack', set: 'dexSet', badge: 'dexBadge', team: 'dexTeam', coop: 'dexCoop', no: 'dexNo',
        tour: 'dexTour', how: 'dexHow', gift: 'dexGift', goal: 'dexGoal', lock: 'dexLock' }[kind];
      if (!k || !heed()) return false;
      hush();
      reactT = Date.now();
      if (kind === 'new' || kind === 'pack' || kind === 'set' || kind === 'badge' || kind === 'tour' || kind === 'gift' || kind === 'goal') { jump(pick(k).replace(/\{t\}/g, t), 18); fx('spark', 6); } else say(pick(k).replace(/\{t\}/g, t), 3200);
      return true;
    },
    thanks: function () { // feedback.js：送出意見之後道謝；不在畫面上、在飛、在問別的回 false（呼叫端用通知）
      if (!heed()) return false;
      hush();
      reactT = Date.now();
      jump(pick('fbThanks'), 18);
      fx('heart', 4);
      return true;
    },
    noisy: function (kind) { // listen.js：車聲或急流水聲很多時給提示；不在畫面上、在飛、在問別的回 false（呼叫端改在結果卡上寫一行）
      if (!heed()) return false;
      hush();
      reactT = Date.now();
      say(pick(kind === 'stream' ? 'streamNoisy' : 'noisy'), 4600);
      return true;
    },
    installable: function (o) { inst = o; }, // app.js：可以安裝（{go}；iOS 是 {ios: true}；null＝已安裝）；秧仔找時機問，取代畫面底部的安裝提示
    think: think,
    pop: function (dlg, line) { // time.js 的時光點彈窗：跳到彈窗照片的下緣、驚喜地說 line；dlg＝null：彈窗關了，回到現在的畫面。站不上去（還沒載入、在聆聽、被抓著）回 false
      if (!Y) return false;
      if (!dlg) { if (mode !== 'pop') return false; hush(); quiet(); mode = 'idle'; dlgNow = null; go(view); return true; }
      var a = find(POP.sel, dlg);
      if (!a || (mode !== 'idle' && mode !== 'sleep' && mode !== 'pet' && mode !== 'pop')) return false;
      if (mode === 'pet') petEnd();
      cancel(); hush(); quiet(); settle();
      mode = 'pop'; dlgNow = dlg;
      el.style.translate = '';
      el.hidden = false;
      attach(POP, a);
      appear(POP);
      later(reduce.matches ? 200 : 650, function () {
        if (mode !== 'pop') return;
        run(1500, function () { pose({ calm: 0, wide: 1.3, beak: 0.4 }); hopUp(14); flap(450, 0.6, 8); fx('bang'); call('trill'); });
        say(line || pick('pop'), 4200, 14);
      });
      return true;
    },
    reveal: function (dlg, line, big) { // dex-reveal.js 的揭曉：站到卡片上緣，跳一下、閃光、說 line（big：稀有的，跳高一點）；換下一張時再叫一次就再演一次。
      // dlg＝null：揭曉關了，回到現在的畫面。站不上去（還沒載入、在聆聽、被抓著）回 false，呼叫端用 2D 的秧仔加文字泡泡
      if (!Y) return false;
      if (!dlg) { if (mode !== 'reveal') return false; hush(); quiet(); mode = 'idle'; dlgNow = null; go(view); return true; }
      var a = find(REVEAL.sel, dlg);
      if (!a || (mode !== 'idle' && mode !== 'sleep' && mode !== 'pet' && mode !== 'reveal')) return false;
      var again = mode === 'reveal' && anchor === a && !el.hidden;
      if (mode === 'pet') petEnd();
      cancel(); hush(); quiet(); settle();
      mode = 'reveal'; dlgNow = dlg;
      if (!again) { el.style.translate = ''; el.hidden = false; attach(REVEAL, a); appear(REVEAL); }
      later(again ? 0 : reduce.matches ? 200 : 600, function () {
        if (mode !== 'reveal') return;
        run(1500, function () { pose({ calm: 0, wide: big ? 1.4 : 1.3, beak: 0.4 }); hopUp(big ? 22 : 14); flap(450, 0.6, 8); fx('spark', 6); if (big) fx('bang'); call('trill'); });
        say(line || pick('reveal'), 3600, big ? 22 : 14);
      });
      return true;
    },
    tell: function (text, mood) { // app.js 的狀態訊息（離線、恢復連線、補送完成）：秧仔在畫面上、閒著就由牠說（mood：good 跳起來、sad 擔心），回 true；不然回 false 照舊用通知
      if (!Y || mode !== 'idle' || fly() || !shown() || offerCb) return false;
      if (busy) { cancel(); settle(); }
      hush();
      if (mood === 'good') { jump(text, 22); fx('spark', 6); call('trill'); }
      else if (mood === 'sad') run(2600, function () { pose({ wide: 1.15, hp: base().hp + 0.2, hr: base().hr + 0.25, blush: 0.2 }); say(text, 2600); });
      else say(text, 2600);
      return true;
    },
    state: function () { return { mode: mode, busy: busy, fly: Boolean(el && fly()), at: stop ? stop.name : '', temp: Boolean(stop && stop.temp), scale: stop ? scale() : 0, D: D ? { on: D.on, x: D.x, y: D.y, vy: D.vy, g: D.g, n: D.n } : null, hover: hitEl ? hitEl.matches(':hover') : null, timers: timers.length, feet: shown() ? (function (b) { var k = b.width / SIZE; return [b.left + Y.feet[0] * k, b.top + Y.feet[1] * k]; })(el.getBoundingClientRect()) : null }; }, // 測試與除錯用
    act: function (name) { var f = ACT[name] || REACT[name]; if (!Y || !f || busy || mode !== 'idle' || !stop) return false; f(); return true; }, // 指定一個動作（揮手、唱歌、被戳的反應…）；在忙就不做，回 false
    enable: function (on) { // 外觀選單的開關：關掉時揮手飛走、打開時飛回來，都不會一下子不見或冒出來
      try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, 'off'); } catch (_) {}
      if (on) { if (!Y) { next = 'reon'; from = { left: innerWidth + 20, top: 40 + Math.random() * innerHeight * 0.25, off: true, way: 'fly' }; } boot(); return; } // 從畫面右邊（外觀選單那一側）飛回來
      var r = Y && mode === 'idle' && !fly() ? shown() : null;
      if (!r || reduce.matches) { quit(); root.classList.add('yz-off'); return; }
      bye(r, pick('off'), function () { el.hidden = true; if (off()) { quit(); root.classList.add('yz-off'); } else go(view); }); // 飛走的途中又打開：回到現在的畫面
    }
  };
})();
