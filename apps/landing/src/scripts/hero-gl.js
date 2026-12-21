const VS =
  'attribute vec2 a;varying vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}';
// trail: velocity in rg (0.5 = still), strength in b. Advected along itself, so it flows and fades like water.
const TRAIL = `precision highp float;varying vec2 v;
uniform sampler2D u_prev;uniform vec2 u_m;uniform vec2 u_pm;uniform vec2 u_vel;uniform float u_asp;uniform float u_on;
float seg(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/max(dot(ba,ba),1e-6),0.,1.);return length(pa-ba*h);}
void main(){
 vec4 c=texture2D(u_prev,v);vec2 vel=c.rg-.5;
 vec4 s=texture2D(u_prev,v-vel*.035);
 vec2 nv=(s.rg-.5)*.965;float k=s.b*.972;
 vec2 asp=vec2(u_asp,1.);
 float d=seg(v*asp,u_pm*asp,u_m*asp);
 float splat=exp(-d*d/.0045)*u_on;
 nv=mix(nv,clamp(u_vel*6.,-.5,.5),splat*.85);
 k=max(k,splat*clamp(length(u_vel)*28.+.35,0.,1.));
 gl_FragColor=vec4(nv+.5,k,1.);
}`;
const FIELD = `precision highp float;varying vec2 v;
uniform vec2 u_res;uniform float u_time;uniform float u_pixel;uniform sampler2D u_trail;uniform sampler2D u_img;uniform vec2 u_isz;uniform float u_has;
uniform float u_form;uniform vec2 u_fc;uniform float u_fz;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.07+vec2(3.1,1.7);a*=.5;}return s;}
float bayer2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
void main(){
 vec2 cell=floor(gl_FragCoord.xy/u_pixel);vec2 frag=(cell+.5)*u_pixel;vec2 uv=frag/u_res;
 vec4 tr=texture2D(u_trail,uv);vec2 vel=tr.rg-.5;float wake=tr.b;
 vec2 q=uv-vel*.32;                                   // the liquid push
 float t=u_time*.07;
 float an=u_res.x/u_res.y;
 vec2 p=q*vec2(an,1.)*3.;
 float drift=fbm(p+vec2(t,-t*.6)+fbm(p*.7-t)*1.4);
 float field=smoothstep(.42,.95,drift)*.42;             // ambient grain
 float ring=sin(wake*22.-u_time*5.)*.5+.5;
 field+=wake*ring*.35;                                  // ripples in the wake
 float face=0.;
 if(u_has>.5){
  vec2 ip=(q-u_fc);float ai=u_isz.x/u_isz.y;
  if(an>ai)ip.y*=ai/an;else ip.x*=an/ai;
  vec2 iuv=ip/u_fz+vec2(.36,.56);
  float inside=step(0.,iuv.x)*step(iuv.x,1.)*step(0.,iuv.y)*step(iuv.y,1.);
  vec3 ic=texture2D(u_img,vec2(iuv.x,1.-iuv.y)).rgb;
  float lum=dot(ic,vec3(.299,.587,.114));
  float con=clamp((lum-.5)*1.5+.5,0.,1.);
  float vign=smoothstep(.85,.25,length((q-u_fc)*vec2(an*.6,1.)));
  face=smoothstep(.12,1.,con)*inside*vign;
  float grain=fbm(cell*.05+t*3.);
  float local=clamp((u_form*(1.-wake*1.4)*1.6-.3-grain*.6)*2.6,0.,1.);
  field=mix(field,max(field*.6,face),local);
 }
 field*=1.-wake*.7;                                    // the cursor parts it
 float th=fract(bayer2(.125*cell)*.015625+bayer2(.25*cell)*.0625+bayer2(.5*cell)*.25+bayer2(cell));
 float outer=step(th+.004,field*1.1);
 float inner=step(th,pow(field,2.4)*1.7-.2);
 vec3 col=mix(vec3(.914,.302,.671),vec3(.957,.953,.937),inner);
 float fade=mix(.38,1.,smoothstep(.12,.55,uv.x));       // calmer under the headline
 gl_FragColor=vec4(col*outer*fade,outer*fade);
}`;

const PRESENCE = `precision highp float;
uniform vec2 u_res;uniform float u_time;uniform float u_zoom;uniform float u_pixel;uniform float u_energy;uniform vec2 u_m;uniform float u_mstr;
uniform sampler2D u_img;uniform vec2 u_isz;uniform float u_reveal;uniform float u_iz;uniform vec2 u_ic;uniform float u_has;uniform float u_mask;uniform float u_con;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}
float bayer2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
void main(){
 vec2 cell=floor(gl_FragCoord.xy/u_pixel);vec2 frag=(cell+.5)*u_pixel;
 vec2 uv=(frag-.5*u_res)/(min(u_res.x,u_res.y)*u_zoom);
 float t=u_time*.12;
 vec2 q=vec2(fbm(uv*2.2+t),fbm(uv*2.2-t+4.1));
 vec2 w=uv+.22*(q-.5)*(.6+u_energy);
 float r=length(w);
 float body=smoothstep(.48,.02,r);
 float tex=fbm(w*3.4+q*2.+t*1.5);
 float rings=.5+.5*sin(r*46.-u_time*1.4);
 float field=clamp(body*(.55+.6*tex)+rings*body*.12*u_energy,0.,1.);
 if(u_has>.5&&u_reveal>.001){
  vec2 ip=frag/u_res-.5;float an=u_res.x/u_res.y,ai=u_isz.x/u_isz.y;
  if(an>ai)ip.y*=ai/an;else ip.x*=an/ai;
  vec2 iuv=ip/u_iz+vec2(u_ic.x,1.-u_ic.y);
  float inside=step(0.,iuv.x)*step(iuv.x,1.)*step(0.,iuv.y)*step(iuv.y,1.);
  vec3 ic=texture2D(u_img,vec2(iuv.x,1.-iuv.y)).rgb;
  float lum=dot(ic,vec3(.299,.587,.114));
  float con=clamp((lum-.5)*u_con+.5,0.,1.);
  float shape=smoothstep(.66,.3,r);
  float imgField=smoothstep(.1,1.15,con)*.92*inside*mix(1.,shape,u_mask);
  float md=length((frag/u_res-u_m)*vec2(an,1.));
  float scrub=u_mstr*exp(-md*md/.02);
  float grain=fbm(cell*.045+vec2(3.1,8.7)+t*.6);
  float local=clamp(((u_reveal-scrub)*1.7-.35-grain)*3.,0.,1.);
  float stray=step(.985,hash(cell+floor(u_time*2.)))*step(.02,imgField)*(1.-local)*u_reveal;
  field=max(mix(field,imgField,local),stray);
 }
 float th=fract(bayer2(.125*cell)*.015625+bayer2(.25*cell)*.0625+bayer2(.5*cell)*.25+bayer2(cell));
 float outer=step(th+.004,field*1.15);
 float inner=step(th,pow(field,2.2)*1.6-.15);
 vec3 col=mix(vec3(.914,.302,.671),vec3(.957,.953,.937),inner);
 gl_FragColor=vec4(col*outer,outer);
}`;

function surface(canvas) {
  const gl = canvas.getContext('webgl', {
    antialias: false,
    premultipliedAlpha: true,
  });
  if (!gl) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return gl;
}

function program(gl, source) {
  const handle = gl.createProgram();
  for (const [type, code] of [
    [gl.VERTEX_SHADER, VS],
    [gl.FRAGMENT_SHADER, source],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(handle, shader);
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(handle, 0, 'a');
  gl.linkProgram(handle);
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
    gl.deleteProgram(handle);
    return null;
  }
  const uniforms = {};
  for (let i = 0; i < gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(handle, i);
    uniforms[name] = gl.getUniformLocation(handle, name);
  }
  return () => {
    gl.useProgram(handle);
    return uniforms;
  };
}

function texture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function setArtwork(gl, use, image) {
  const u = use();
  gl.activeTexture(gl.TEXTURE1);
  texture(gl);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.uniform1i(u.u_img, 1);
  if (!image) return;
  const upload = () => {
    if (gl.isContextLost()) return;
    use();
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.uniform2f(u.u_isz, image.naturalWidth, image.naturalHeight);
    gl.uniform1f(u.u_has, 1);
  };
  if (image.naturalWidth) upload();
  else image.addEventListener('load', upload, { once: true });
}

// The two trail buffers alternate so each pass advects the previous frame.
function trailBuffer(gl) {
  const framebuffer = gl.createFramebuffer();
  gl.activeTexture(gl.TEXTURE0);
  const tex = texture(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    tex,
    0,
  );
  return { framebuffer, tex };
}

function background(canvas, image, start) {
  const gl = surface(canvas);
  if (!gl) return null;
  const trail = program(gl, TRAIL);
  const field = program(gl, FIELD);
  if (!trail || !field) return null;
  setArtwork(gl, field, image);
  let next = trailBuffer(gl);
  let prev = trailBuffer(gl);
  let width = 0,
    height = 0;
  let form = 0;
  const m = {
    x: 0.65,
    y: 0.5,
    px: 0.65,
    py: 0.5,
    vx: 0,
    vy: 0,
    on: 0,
    lastMove: -Infinity,
  };
  function move(x, y) {
    m.vx = x - m.x;
    m.vy = y - m.y;
    m.x = x;
    m.y = y;
    m.on = 1;
    m.lastMove = performance.now();
  }
  function draw(now, dpr) {
    const w = Math.max(64, Math.round(canvas.width / 6)),
      h = Math.max(64, Math.round(canvas.height / 6));
    if (width !== w || height !== h) {
      width = w;
      height = h;
      gl.activeTexture(gl.TEXTURE0);
      for (const buffer of [prev, next]) {
        gl.bindTexture(gl.TEXTURE_2D, buffer.tex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          w,
          h,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          null,
        );
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.framebuffer);
        gl.clearColor(0.5, 0.5, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    const target = now - m.lastMove > 900 ? 1 : 0;
    form += (target - form) * (target > form ? 0.012 : 0.08);

    const t = trail();
    gl.bindFramebuffer(gl.FRAMEBUFFER, next.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, prev.tex);
    gl.uniform1i(t.u_prev, 0);
    gl.uniform2f(t.u_m, m.x, m.y);
    gl.uniform2f(t.u_pm, m.px, m.py);
    gl.uniform2f(t.u_vel, m.vx, m.vy);
    gl.uniform1f(t.u_asp, canvas.width / canvas.height);
    gl.uniform1f(t.u_on, m.on * (Math.hypot(m.vx, m.vy) > 0.0004 ? 1 : 0.25));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    [prev, next] = [next, prev];
    m.px = m.x;
    m.py = m.y;
    m.vx *= 0.6;
    m.vy *= 0.6;

    const u = field();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, prev.tex);
    gl.uniform1i(u.u_trail, 0);
    const narrow = canvas.clientWidth < 820;
    gl.uniform2f(u.u_res, canvas.width, canvas.height);
    gl.uniform1f(u.u_time, (now - start) / 1000);
    gl.uniform1f(u.u_pixel, Math.round((narrow ? 4 : 5) * dpr));
    gl.uniform1f(u.u_form, form);
    gl.uniform2f(u.u_fc, narrow ? 0.5 : 0.47, narrow ? 0.55 : 0.52);
    gl.uniform1f(u.u_fz, narrow ? 1.3 : 1.7);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  return {
    draw,
    move,
    leave: () => {
      m.on = 0;
    },
  };
}

const frames = {
  face: {
    intro: true,
    pixel: 3,
    energy: 0.5,
    iz: 1.25,
    icx: 0.36,
    icy: 0.44,
    mask: 1,
  },
  det1: {
    pixel: 2,
    energy: 0.35,
    iz: 1.8,
    icx: 0.45,
    icy: 0.43,
    mask: 0,
    con: 1.15,
  },
  det2: {
    pixel: 3,
    energy: 0.6,
    iz: 4.6,
    icx: 0.57,
    icy: 0.65,
    mask: 0,
    con: 1.45,
  },
  det4: { pixel: 2, energy: 0.9, zoom: 0.9 },
};

function windowView(canvas, image, start) {
  const gl = surface(canvas);
  if (!gl) return null;
  const view = program(gl, PRESENCE);
  if (!view) return null;
  const o = frames[canvas.id];
  const art = o.iz ? image : null;
  setArtwork(gl, view, art);
  const u = view();
  gl.uniform1f(u.u_zoom, o.zoom ?? 1);
  gl.uniform1f(u.u_iz, o.iz ?? 1);
  gl.uniform2f(u.u_ic, o.icx ?? 0.37, o.icy ?? 0.44);
  gl.uniform1f(u.u_mask, o.mask ?? 1);
  gl.uniform1f(u.u_con, o.con ?? 1.3);

  let mx = 0.5,
    my = 0.5,
    strength = 0,
    tx = 0.5,
    ty = 0.5,
    target = 0,
    readyAt;
  function draw(now, dpr) {
    const time = (now - start) / 1000;
    mx += (tx - mx) * 0.12;
    my += (ty - my) * 0.12;
    strength += (target - strength) * 0.08;
    let reveal = art ? 1 : 0;
    if (o.intro) {
      if (art.naturalWidth) readyAt ??= now;
      const since = readyAt ? (now - readyAt) / 1000 : 0;
      const k = Math.min(1, Math.max(0, (since - 0.5) / 2.8));
      const cycle = Math.max(0, Math.sin(time * 0.22 - 1.2));
      reveal = Math.max(0, k * k * (3 - 2 * k) - cycle ** 3 * 0.9);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(u.u_res, canvas.width, canvas.height);
    gl.uniform1f(u.u_time, time);
    gl.uniform1f(u.u_pixel, Math.max(1, Math.round(o.pixel * dpr)));
    gl.uniform1f(u.u_energy, o.energy + strength * 0.3);
    gl.uniform2f(u.u_m, mx, my);
    gl.uniform1f(u.u_mstr, strength);
    gl.uniform1f(u.u_reveal, reveal);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  return {
    draw,
    move(x, y) {
      tx = x;
      ty = y;
      target = 0.9;
    },
    leave() {
      target = 0;
    },
  };
}

export function createScene(hero) {
  const image = new Image();
  const start = performance.now();
  const views = [];
  for (const canvas of hero.querySelectorAll('canvas')) {
    const field = canvas.id === 'field';
    const create = field ? background : windowView;
    let renderer = create(canvas, image, start);
    if (!renderer) continue;
    if (field || canvas.id === 'face') {
      const host = field ? hero : hero.querySelector('.stage');
      host.addEventListener('pointermove', (event) => {
        const bounds = canvas.getBoundingClientRect();
        renderer?.move(
          (event.clientX - bounds.left) / bounds.width,
          1 - (event.clientY - bounds.top) / bounds.height,
        );
      });
      host.addEventListener('pointerleave', () => renderer?.leave());
    }
    const reset = () => {
      canvas.removeAttribute('data-live');
      canvas.width = 1;
    };
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      renderer = null;
      reset();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      renderer = create(canvas, image, performance.now());
    });
    views.push({
      reset,
      draw(now, dpr) {
        if (!renderer) return;
        if (
          !field &&
          !frames[canvas.id].intro &&
          frames[canvas.id].iz &&
          !image.naturalWidth
        )
          return;
        const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        renderer.draw(now, dpr);
        if (!canvas.hasAttribute('data-live')) canvas.dataset.live = '';
      },
    });
  }
  if (!views.length) return null;
  image.src = '/img/keyart.webp';
  return {
    draw(now) {
      const dpr = Math.min(devicePixelRatio || 1, 1.5);
      for (const view of views) view.draw(now, dpr);
    },
    reset() {
      for (const view of views) view.reset();
    },
  };
}
