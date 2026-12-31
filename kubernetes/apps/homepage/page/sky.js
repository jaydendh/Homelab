// Moves the picture behind a tab. The still picture is always there; when the browser has a real
// graphics card, a canvas over it draws the same picture with its parts in motion. Most of the
// work is in the still and its hidden map (scenes/source/maps), so each frame costs little.
const FRAME = 1000 / 30, WIDEST = 2240, AGAIN = 1800;

const NOISE = `#version 300 es
precision highp float;precision highp int;
uniform sampler2D pic,map;uniform vec4 fit;uniform vec2 size;uniform float t;out vec4 o;
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float h3(vec3 p){p=fract(p*.1031);p+=dot(p,p.zyx+31.32);return fract((p.x+p.y)*p.z);}
float n2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+1.),f.x),f.y);}
float n3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1)),f.x),f.y),f.z);}
const mat2 M=mat2(.8,.6,-.6,.8);
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<6;i++){s+=a*n2(p);p=M*p*2.03;a*=.5;}return s;}
float stars(vec2 u,float d){vec2 g=u*d,i=floor(g);float r=h1(i);vec2 c=vec2(h1(i+7.),h1(i+19.))*.6+.2;return smoothstep(.09,.0,length(fract(g)-c))*step(.965,r)*(.25+.75*h1(i+3.))*(1.+.7*sin(t*(.6+1.8*h1(i+5.))+r*900.)*smoothstep(0.,4.,t));}
// light -> screen, and back
vec3 tone(vec3 c){c=max(c,0.);c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);return pow(clamp(c,0.,1.),vec3(1./2.2));}
vec3 light(vec3 y){y=pow(min(y,.985),vec3(2.2));vec3 a=2.51-2.43*y,b=.03-.59*y;return (-b+sqrt(max(b*b+.56*a*y,0.)))/(2.*a);}
vec2 at(vec2 u){return u/vec2(3.2,2.)+.5;}
vec3 still(vec2 u){return light(texture(pic,at(u)).rgb);}
vec3 hid(vec2 u){return texture(map,at(u)).rgb;}
// starts exactly on the still, and gets going from there
float go(){return smoothstep(0.,5.,t);}
float twinkle(vec2 u,vec3 c){return 1.+1.5*go()*(n3(vec3(u*30.,t*.9))-.5)*smoothstep(.02,.08,c.g);}
`;
const MAIN = `
void main(){vec2 u=((gl_FragCoord.xy/size)*fit.xy+fit.zw-.5)*vec2(3.2,2.);
u/=1.+go()*(.03+.02*(.5-.5*cos(t*.07)));
o=vec4(tone(scene(u))+(h1(gl_FragCoord.xy)-.5)/255.,1);}`;

// The two landscapes share everything but their sky and its colours.
const LAND = `
vec3 scene(vec2 u){
 vec3 m=hid(u);float near=m.r*m.r;
 vec2 w=u+vec2(sin(t*.12),.3*sin(t*.09))*.05*near*go();
 m=hid(w);float wet=m.g*(1.-m.b),far=1.-m.r;
 float r1=n2(vec2(u.x*16.+t*.25,u.y*90.+t*1.1)),r2=n2(vec2(u.x*34.-t*.4,u.y*170.+t*1.7));
 vec3 c=still(w+vec2(r1-.5,(r2-.5)*.6)*.022*wet*go());
 c*=1.+wet*go()*1.5*(r1*r2*2.2-.55);
 vec3 a=sky(u,0.),b=sky(u,t);c*=mix(vec3(1),(b+.002)/(a+.002),m.b);
 float y=(u.y-HORIZON)/.16;
 float mist=fbm(vec2(u.x*1.5-t*.035,u.y*5.+t*.012))*fbm(vec2(u.x*3.1-t*.06,u.y*7.-3.));
 c+=MIST*go()*exp(-y*y)*(1.-m.b)*far*far*smoothstep(.12,.42,mist);
 return c;}`;

const DRAW = {
  // Saturn: the rings turn, the ship burns, the stars twinkle
  saturn: `
vec3 scene(vec2 u){
 vec3 c=still(u);vec3 rd=normalize(vec3(u,1.9)),C=vec3(-3.05,.55,4.6),N=normalize(vec3(.215,1.,-.135));float Rp=1.75;
 float b=-dot(C,rd),d2=dot(C,C)-b*b,tp=d2<Rp*Rp?-b-sqrt(Rp*Rp-d2):1e9,k=dot(C,N)/dot(rd,N);
 vec3 p=rd*k-C;float r=length(p)/Rp;
 if(k>0.&&k<tp&&r>1.22&&r<4.2){
  vec3 X=normalize(cross(N,vec3(0,0,1))),Z=cross(X,N);float an=atan(dot(p,Z),dot(p,X)),g=0.,s=0.;
  for(int i=0;i<2;i++){float q=r*5.+.5*float(i),j=floor(q),w=1.-abs(2.*fract(q)-1.),v=an+t*.16*pow(1.6/((j+.5)/5.),1.5)+j;vec2 e=vec2(cos(v),sin(v));
   g+=w*n3(vec3(e*4.,r*70.));s+=w*pow(n3(vec3(e*22.,r*90.)),6.);}
  c*=1.+go()*(1.15*(g-.5)+2.4*s);
 }else if(d2>Rp*Rp&&length(u-vec2(1.12,.12))>.09)c*=twinkle(u,c);
 vec2 dir=normalize(vec2(-.32,-1.)),q=u-vec2(.74,-.56);float al=dot(q,dir),ac=abs(dot(q,vec2(-dir.y,dir.x))),l=length(q);
 float burn=n2(vec2(al*42.-t*7.,ac*160.));
 c+=go()*vec3(.25,.75,.95)*exp(-ac*120.)*smoothstep(0.,.02,al)*smoothstep(.30,.0,al)*burn*1.3;
 c+=go()*vec3(.6,.85,1.)*(.00016/(l*l+.0001))*(.2+.8*n2(vec2(t*5.,3.)));
 return c;}`,

  // The hull: a light slides over it, and pulses run along the strip
  hull: `
vec2 pt(float x){float a=.62,b=-.30,c=-.17;mat3 y=mat3(cos(a),0,-sin(a),0,1,0,sin(a),0,cos(a)),e=mat3(1,0,0,0,cos(b),sin(b),0,-sin(b),cos(b)),z=mat3(cos(c),sin(c),0,-sin(c),cos(c),0,0,0,1);vec3 w=e*z*y*vec3(x,.66,-1.452)-vec3(.35,.15,-6.1);return 2.35*w.xy/w.z;}
vec3 scene(vec2 u){
 vec3 c=still(u),m=hid(u);vec2 w=m.rg*2.-1.;float g=m.b*m.b;
 float s=mix(-1.7,1.7,fract(t/13.)),d=(w.x+.45*w.y-s)/.24,d2=(w.x-.3*w.y+mix(-1.8,1.8,fract(t/21.+.4)))/.18;
 c+=go()*g*(vec3(.75,.86,1.)*exp(-d*d)*.8+vec3(1.,.9,.75)*exp(-d2*d2)*.3);
 vec2 a=pt(-4.55),b=pt(4.55),e=b-a;float L=length(e),k=dot(u-a,e)/(L*L),o=abs(dot(u-a,vec2(-e.y,e.x)))/L,on=smoothstep(-.01,.02,k)*smoothstep(1.02,.98,k);
 float g0=dot(pt(-1.35)-a,e)/(L*L),g1=dot(pt(-.05)-a,e)/(L*L);vec3 col=mix(vec3(1.,.93,.84),vec3(.55,1.,.1),smoothstep(g0-.02,g0+.02,k)*smoothstep(g1+.02,g1-.02,k));
 float run=0.;for(int i=0;i<3;i++){float x=fract(t*.075+float(i)*.37)*1.3-.15-k;run+=x>0.?exp(-x*16.):exp(x*(45.-900.*min(o,.04)));}
 c*=1.+go()*on*exp(-o*70.)*(run*1.1-.45);
 c+=go()*on*col*run*(.13*exp(-o*30.)+.035*exp(-o*9.));
 for(float i=0.;i<2.;i++){vec2 v=u*(7.+5.*i)+vec2(t*.11,t*.05)*(1.+i)+i*9.,n=floor(v),f=fract(v)-.5-.3*vec2(h1(n)-.5,h1(n+3.)-.5);c+=go()*.05*step(.8,h1(n+7.))*smoothstep(.05,.0,length(f))*(.5+.5*sin(t+h1(n)*40.));}
 return c;}`,

  // The eclipse: clouds and mist drift, the corona and the last bit of sun live, the water ripples
  eclipse: `
#define HORIZON -.03
#define MIST vec3(.045,.13,.26)
vec3 sky(vec2 u,float t){
 vec3 c=mix(vec3(.10,.36,.72),vec3(.006,.03,.12),smoothstep(-.15,.75,u.y));
 float st=fbm(vec2(u.x*.9+u.y*.6-t*.022,u.y*9.-u.x*.8+t*.03));c+=vec3(.05,.15,.27)*(1.+.9*min(t*.2,1.))*smoothstep(.42,.8,st)*smoothstep(.62,.0,abs(u.y-.12));
 vec2 q=u-vec2(.62,.62);float r=length(q);c+=vec3(.12,.30,.62)*exp(-r*2.6)*.9;
 float R0=.125,cor=exp(-max(r-R0,0.)*22.)*smoothstep(R0-.006,R0+.004,r),an=atan(q.y,q.x);
 c+=vec3(1.,.97,.9)*cor*(1.1+.5*n2(vec2(an*5.,2.)));
 float ray=n3(vec3(q/max(r,.01)*4.5,t*.22));c+=vec3(.55,.75,1.)*exp(-max(r-R0,0.)*8.)*smoothstep(R0,R0+.01,r)*min(t*.2,1.)*.7*ray*ray;
 vec2 dm=q-vec2(-.107,-.055);float dl=length(dm),f=1.+min(t*.2,1.)*(.22*sin(t*.7)+.12*sin(t*1.9));
 c+=f*vec3(1.,.98,.94)*(.0042/(dl*dl+.0006))*.55;
 c+=f*vec3(.5,.7,1.)*exp(-abs(dot(dm,normalize(vec2(-.38,.92))))*160.)*exp(-dl*3.2/f)*.55;
 if(r<R0)c=mix(c,vec3(.012,.03,.08)+vec3(1.)*f*(.0042/(dl*dl+.0006))*.25,smoothstep(R0,R0-.004,r));
 return c;}${LAND}`,

  dawn: `
#define HORIZON -.06
#define MIST vec3(.10,.075,.055)
vec3 sky(vec2 u,float t){
 vec3 c=mix(vec3(.10,.36,.72),vec3(.006,.03,.12),smoothstep(-.15,.75,u.y));
 float st=fbm(vec2(u.x*.9+u.y*.6-t*.022,u.y*9.-u.x*.8+t*.03));c+=vec3(.05,.15,.27)*(1.+.9*min(t*.2,1.))*smoothstep(.42,.8,st)*smoothstep(.62,.0,abs(u.y-.12));
 vec2 q=u-vec2(.36,.30);float r=length(q),f=1.+min(t*.2,1.)*(.25*sin(t*.6)+.1*sin(t*1.7));
 c+=vec3(.12,.30,.62)*exp(-r*2.6)*.9*(.6+.4*f);
 c+=f*vec3(.75,.92,1.)*(.0011/(r*r+.0009));c+=f*vec3(.5,.7,1.)*exp(-abs(q.y)*90.)*exp(-abs(q.x)*2.4/f)*.35;
 float g=dot(c,vec3(.2,.5,.3));return mix(vec3(g),c.bgr,.62)*vec3(.62,.49,.44);}${LAND}`,

  // Setlist's town at night: rain falls, and the lights and neon flicker
  town: `
vec3 scene(vec2 u){
 vec3 c=still(u);float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b)),neon=smoothstep(.15,.6,hi-lo);
 c*=1.+go()*neon*(.55*n3(vec3(u*3.,t*1.3))-.22);
 c=mix(c,c*twinkle(u,c),.5*(1.-neon));
 for(float i=0.;i<3.;i++){vec2 g=vec2((u.x+u.y*.05)*(46.+22.*i)+i*7.,u.y*(2.2+.8*i)+t*(3.4-.6*i)),n=floor(g);g.y+=h1(vec2(n.x,i))*9.;n=floor(g);vec2 f=fract(g);
  c+=go()*vec3(.30,.27,.45)*(.10-.025*i)*step(.72,h1(n+i))*smoothstep(.10,.0,abs(f.x-.5))*smoothstep(0.,.1,f.y)*smoothstep(.45,.1,f.y);}
 return c;}`,

  // The planet turns under us. Cheap enough to draw it whole.
  orbit: `
vec3 scene(vec2 u){
 vec3 rd=normalize(vec3(u,1.7)),C=vec3(1.7,-7.15,7.4);float Rp=6.9;vec3 L=normalize(vec3(-.40,-.205,1.7));
 vec3 c=vec3(.0012,.002,.004)+stars(u,52.)*.6+stars(u+3.,30.)*.35;
 float b=-dot(C,rd),d2=dot(C,C)-b*b;vec3 cl=-rd*b;float sd=max(dot(rd,L),0.),f=1.+go()*(.16*sin(t*.5)+.07*sin(t*1.3));
 if(d2<Rp*Rp){float k=-b-sqrt(Rp*Rp-d2);vec3 p=rd*k,n=(p-C)/Rp;float w=dot(n,L),mu=max(dot(n,-rd),0.),a=t*.007;
  vec3 q=n;q.xy=mat2(cos(a),sin(a),-sin(a),cos(a))*q.xy;q*=7.;float cd=fbm(q.xy*1.8+fbm(q.yz*3.+t*.008)*1.6+q.z);cd=smoothstep(.42,.78,cd);
  c=mix(vec3(.004,.011,.022),vec3(.16,.19,.22),cd)*(smoothstep(-.10,.35,w)*2.+.05);
  float hz=pow(1.-mu,5.);c+=vec3(.03,.22,.42)*hz*(.12+1.7*f*pow(sd,26.));c+=f*vec3(.6,.42,.25)*hz*pow(sd,160.)*1.3;
  float ci=smoothstep(.62,.8,fbm(q.xz*2.4+2.))*smoothstep(.72,.95,n2(q.xz*90.))*(1.-cd)*smoothstep(.0,.4,mu);c+=vec3(1.,.62,.25)*ci*.42*(1.+.6*sin(t*2.+h1(floor(q.xz*60.))*50.));
 }else{float h=sqrt(d2)-Rp,a=exp(-h*16.),a2=exp(-h*60.);
  c+=vec3(.05,.28,.62)*a*(.05+1.5*f*pow(sd,18.));c+=f*vec3(.9,.62,.38)*a2*pow(sd,70.)*1.5;c+=vec3(.25,.6,.8)*a2*(.06+pow(sd,24.));
  vec2 q=u-L.xy/L.z*1.7;float l=length(q);c+=f*vec3(1.,.95,.88)*(.0016/(l*l+.0005))*smoothstep(-.01,.03,h);}
 vec2 q=u-L.xy/L.z*1.7;float l=length(q);c+=f*vec3(1.,.86,.7)*exp(-l*6.)*.22;c+=f*vec3(.5,.7,1.)*exp(-abs(q.y)*110.)*exp(-abs(q.x)*3./f)*.28;
 return c;}`,

  // The black hole: the disc flows along its hidden map, in two takes that fade into each other
  hole: `
vec3 scene(vec2 u){
 vec3 m=hid(u);vec2 v=m.rg-.5;v*=min(1.,.22/max(length(v),.01))*smoothstep(.1,.6,m.b)*go();
 float k=t*.45+n2(u*5.)*.6,a=fract(k),b=fract(k+.5);
 vec3 c=mix(still(u-v*(a-.5)*.62),still(u-v*(b-.5)*.62),abs(2.*a-1.));
 float swirl=n2(vec2(dot(u,vec2(.95,-.31))*9.-t*1.4,dot(u,vec2(.31,.95))*26.));
 c*=1.+go()*m.b*(.7*(swirl-.5)+.10*sin(t*.8));
 return length(u-vec2(.52,.10))<.45?c:c*mix(twinkle(u,c),1.,m.b);}`,

  // The comet: its tail streams away, dust flies past, and its light flickers over the ground
  comet: `
vec3 scene(vec2 u){
 vec2 dir=normalize(vec2(-.62,.78)),nor=vec2(-dir.y,dir.x),q=u-vec2(-.62,.60);float al=dot(q,dir),sa=dot(q,nor),ac=abs(sa),l=length(q);
 float up=hid(u).r-.4;vec2 w=u-(dir*.6*sin(t*.10)+nor*.5*sin(t*.077))*.05*up*go()*smoothstep(.03,.25,ac+max(-al,0.));
 vec3 c=still(w);
 float fl=n2(vec2(t*2.3,1.))*.6+n2(vec2(t*6.,7.))*.4;c*=1.+go()*(fl-.5)*.5*exp(-l*1.3);
 float tail=exp(-pow(ac/.03,2.))*smoothstep(0.,.03,al),st=n2(vec2(al*11.-t*3.4,sa*130.))*.6+n2(vec2(al*26.-t*6.,sa*210.+5.))*.4;
 c*=1.+go()*tail*(st-.5)*1.9;
 c+=go()*vec3(.55,.75,1.)*exp(-ac*26.)*smoothstep(0.,.05,al)*exp(-al*2.2)*pow(n2(vec2(al*6.-t*2.4,sa*46.)),3.)*.9;
 for(float i=0.;i<3.;i++){vec2 g=vec2((al-t*(.20+.11*i))*(20.+9.*i),sa*(46.+18.*i)/(1.+max(al,0.)*.8)+i*7.),n=floor(g);
  float near=exp(-ac*(4.5+i))*exp(-max(al,0.)*.9)*smoothstep(-.05,.1,al);vec2 e=fract(g)-vec2(h1(n+1.7),h1(n+5.1))*.6-.2;e.x*=.35;
  c+=go()*vec3(.85,.93,1.)*smoothstep(.12,.0,length(e))*step(1.-.38*near,h1(n+i))*(.15+1.1*near);}
 return c;}`,
};
const MAPS = ["hull", "eclipse", "dawn", "hole", "comet"];

let gl, canvas, programs = {}, run = 0, scale = 1, dead = false;

export const moves = () => !dead && !matchMedia("(prefers-reduced-motion: reduce)").matches;

function begin(box) {
  if (canvas) return true;
  canvas = document.createElement("canvas");
  // "caveat": a computer without a real graphics card says no here, and keeps the still
  gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
  if (!gl) return !(dead = true);
  canvas.addEventListener("webglcontextlost", stop);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  box.after(canvas);
  return true;
}

function stop() {
  dead = true;
  run++;
  canvas.classList.remove("on");
}

function program(name) {
  if (programs[name]) return programs[name];
  const p = gl.createProgram();
  for (const [kind, text] of [[gl.VERTEX_SHADER, "#version 300 es\nlayout(location=0) in vec2 a;void main(){gl_Position=vec4(a,0,1);}"], [gl.FRAGMENT_SHADER, NOISE + DRAW[name] + MAIN]]) {
    const s = gl.createShader(kind);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join(" ")}`);
  return (programs[name] = { p, at: Object.fromEntries(["pic", "map", "fit", "size", "t"].map((n) => [n, gl.getUniformLocation(p, n)])) });
}

const textures = [];
function texture(slot, img) {
  gl.activeTexture(gl.TEXTURE0 + slot);
  gl.deleteTexture(textures[slot]);
  gl.bindTexture(gl.TEXTURE_2D, (textures[slot] = gl.createTexture()));
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, slot ? gl.NONE : gl.BROWSER_DEFAULT_WEBGL);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, slot ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
  if (!slot) gl.generateMipmap(gl.TEXTURE_2D);
}

// Fades out what moves now. The still of the next tab shows until its own picture starts.
export function rest() {
  run++;
  canvas?.classList.remove("on");
}

// box: the element whose pictures lie below, img: the loaded still, at: which part (in %) stays in sight
export async function sky(box, img, name, at, map) {
  if (!moves()) return;
  const mine = ++run;
  let hidden;
  if (MAPS.includes(name)) {
    hidden = new Image();
    hidden.src = map;
    try { await hidden.decode(); } catch { return; }
  }
  // the last picture has faded out by then, and the new still is there
  await new Promise((done) => setTimeout(done, 900));
  if (mine !== run || !begin(box)) return;
  let now;
  try { now = program(name); } catch (e) { console.warn("The picture stays still.", e.message); return; }
  gl.useProgram(now.p);
  texture(0, img);
  if (hidden) texture(1, hidden);
  gl.uniform1i(now.at.pic, 0);
  gl.uniform1i(now.at.map, 1);
  let t = 0, last = 0, slow = 0, seen = 0;
  const frame = (ms) => {
    if (mine !== run) return;
    requestAnimationFrame(frame);
    const gap = ms - last;
    if (gap < FRAME - 4) return;
    last = ms;
    // almost black under the numbers: nobody would see it move
    if (gap > 1000 || Number(document.documentElement.style.getPropertyValue("--far")) >= 0.98) return;
    t += Math.min(gap, 100) / 1000;
    // too slow for this computer: fewer pixels, and in the end the still
    seen++;
    if (gap > 60) slow++;
    if (seen === 24) {
      if (slow > 14) {
        if (scale < 0.4) return stop();
        scale *= 0.65;
      }
      seen = slow = 0;
    }
    const { clientWidth: w, clientHeight: h } = canvas, sharp = Math.min(devicePixelRatio, WIDEST / w, WIDEST / h) * scale;
    const W = Math.max(1, Math.round(w * sharp)), H = Math.max(1, Math.round(h * sharp));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
      gl.viewport(0, 0, W, H);
    }
    // like object-fit: cover
    const x = Math.min(1, w / h / 1.6), y = Math.min(1, 1.6 / (w / h));
    gl.uniform4f(now.at.fit, x, y, (at / 100) * (1 - x), (1 - y) / 2);
    gl.uniform2f(now.at.size, W, H);
    gl.uniform1f(now.at.t, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.classList.toggle("on", t < AGAIN);
    if (t > AGAIN + 2) t = 0; // the noise gets coarse after hours, so start again behind the still
  };
  requestAnimationFrame(frame);
}
