import { BAR, CUES, TRACK_SECONDS, creditCue, frameAt, type Frame } from "./about-timeline"

const vertexSource = `attribute vec2 position; void main(){gl_Position=vec4(position,0.,1.);}`

const fragmentSource = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 resolution;
uniform float time;
uniform float fadeIn;
uniform float fadeOut;
uniform float eyeRise;
uniform float eyeOpen;
uniform float portal;
uniform float dive;
uniform float sea;
uniform float tunnel;
uniform float ascent;
uniform float bloom;
uniform float crawlScroll;
uniform float crawlLength;
uniform float crawlWidth;
uniform float beat;
uniform float barPulse;
uniform float bass;
uniform float treble;
uniform sampler2D crawlText;
const float PORTAL_AT=${CUES.portal.toFixed(3)};

const float PI=3.14159265;
const vec3 GOLD=vec3(1.,.66,.26);
const vec3 HOT=vec3(1.,.93,.74);
const vec3 VIOLET=vec3(.42,.16,.78);
const vec3 MAGENTA=vec3(.85,.22,.62);
const vec3 CYAN=vec3(.25,.75,.95);
const float HORIZON=.06;
const float FOCAL=1.55;
const float CAMERA=1.;
const float CRAWL_LIFT=.16;
const float CRAWL_NEAR=1.05;

float hash(vec2 p){p=fract(p*vec2(443.897,441.423));p+=dot(p,p.yx+19.19);return fract((p.x+p.y)*p.x);}
float noise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}
float stroke(float d,float w){return smoothstep(w,0.,abs(d));}
float halo(float d,float w){return w/(abs(d)+w);}

vec3 tunnelScene(vec2 p,float tt){
  float r=max(length(p),.012);
  float a=atan(p.y,p.x);
  float depth=.32/r;
  float z=depth+tt*5.5;
  float u=a/(2.*PI);
  float ribs=stroke(fract(z*1.1)-.5,.03)*(.55+.45*stroke(fract(z*.275)-.5,.3));
  float fine=stroke(fract(z*4.4)-.5,.06)*.18;
  float spokes=stroke(fract(u*12.+.5)-.5,.004/r)*.7;
  vec2 cell=vec2(u*40.,z*2.2);
  vec2 id=floor(cell);
  vec2 f=fract(cell)-.5;
  float h=hash(id);
  float k=floor(h*7.);
  float rune=(stroke(f.x-.18*sin(k*2.1),.06)*step(abs(f.y),.32)+stroke(f.y-.22*cos(k*1.3),.06)*step(abs(f.x),.28)*step(.4,fract(h*13.)))*step(.42,h);
  float lane=floor(u*260.);
  float streak=stroke(fract(u*260.)-.5,.18)*step(.9,hash(vec2(lane,7.)))*smoothstep(.75,1.,fract(depth*.18-tt*1.6+hash(vec2(lane,3.))));
  float far=exp(-max(0.,depth-3.)*.3);
  float near=smoothstep(.02,.25,r);
  vec3 c=(GOLD*(ribs+fine+spokes)+mix(GOLD*.85,MAGENTA,step(.82,h))*rune*.7)*far*near;
  c+=HOT*streak*smoothstep(.1,.6,r)*.9;
  c+=VIOLET*(.12+.1*sin(z*.6))*far*near;
  c+=HOT*exp(-r*5.5)*1.3+VIOLET*.35*exp(-r*1.5);
  float ping=fract((time-0.052)/(60./110.));
  c+=HOT*stroke(r-(.12+ping*1.6),.025)*exp(-ping*3.2)*.7;
  return c*(1.+beat*.35);
}

vec2 eyeCenter(){return vec2(0.,mix(-.42,.19,eyeRise));}

vec3 eyeArt(vec2 q,float glowGain){
  float r=length(q);
  float a=atan(q.y,q.x);
  vec3 c=vec3(0.);
  float spin=time*.045;
  for(int i=0;i<3;i++){
    float fi=float(i);
    float R=.30+fi*.034;
    float gaps=step(.18,fract((a+spin*(fi-1.)*1.7)/(2.*PI)*(4.+fi*2.)));
    c+=GOLD*(stroke(r-R,.0024)*1.1+halo(r-R,.0016)*.22)*gaps;
  }
  float ticks=step(.82,fract(a/(2.*PI)*48.+spin*3.))*stroke(r-.405,.012)*step(.0,1.);
  c+=GOLD*ticks*.55;
  float cross=stroke(abs(q.x)-abs(q.y),.0016)*smoothstep(.43,.36,r)*smoothstep(.2,.26,r);
  c+=GOLD*cross*.35;

  for(int s=0;s<2;s++){
    float side=s==0?-1.:1.;
    vec2 cc=vec2(side*.02,-.2);
    float cr=length(q-cc);
    float outer=smoothstep(.18,.21,q.x*side);
    float span=smoothstep(.03,-.03,q.y)*smoothstep(-.66,-.5,q.y);
    float grow=smoothstep(.02,-.18,q.y)*smoothstep(-.66,-.38,q.y);
    float thick=.004+.026*grow;
    float dist=abs(cr-.3);
    float band=smoothstep(thick,thick-.004,dist)*outer*span;
    float rim=stroke(dist-thick,.0022)*outer*span;
    float bevel=clamp((cr-.3)/max(thick,.001)*side*sign(q.x),-1.,1.);
    float sheen=.5+.5*sin(q.y*22.-time*.5);
    vec3 metal=mix(vec3(.35,.17,.06),mix(GOLD,HOT,.6),.5+.5*bevel)*(.75+.5*sheen);
    c+=metal*band+HOT*rim*.7+GOLD*halo(dist-thick,.004)*outer*span*.25;
  }

  float b=max(.0001,.135*eyeOpen);
  float aw=.235;
  float R=(aw*aw+b*b)/(2.*b);
  float lid=max(length(q-vec2(0.,-(R-b)))-R,length(q-vec2(0.,R-b))-R);
  float inside=smoothstep(.003,-.003,lid);
  c+=HOT*stroke(lid,.0035)*1.3+GOLD*halo(lid,.006)*.5;
  c=mix(c,vec3(.012,.008,.03),inside*.92);

  float iris=.098;
  float pupil=mix(.042,.094,portal)*(1.+.06*beat*step(.5,glowGain));
  float spikes=pow(max(0.,cos(a*26.+time*.15)),6.)*smoothstep(iris*.98,iris*.55,r)*smoothstep(pupil*.95,pupil*1.25,r);
  vec3 irisColor=GOLD*(stroke(r-iris,.003)*1.2+spikes*.95)+VIOLET*.35*smoothstep(iris,pupil,r);
  irisColor+=HOT*halo(r-pupil,.004)*.35;
  vec3 pupilColor=vec3(.003,.002,.01);
  if(portal>0.&&r<pupil*1.05){pupilColor=mix(pupilColor,tunnelScene(q/pupil,time-PORTAL_AT),portal);}
  irisColor=mix(irisColor,pupilColor,smoothstep(pupil+.002,pupil-.002,r));
  irisColor+=HOT*smoothstep(.016,.0,length(q-vec2(-.032,.034)))*.75*(1.-portal);
  c+=irisColor*inside;

  c+=GOLD*.16*exp(-r*5.)*glowGain+VIOLET*.12*exp(-r*2.2);
  c+=HOT*portal*.35*exp(-r*7.)*(1.+beat*.5);
  return c;
}

vec3 sky(vec3 d,float glowGain){
  vec2 s=d.xy/max(d.z,.001);
  float up=s.y;
  vec3 c=mix(vec3(.05,.018,.09),vec3(.006,.004,.02),smoothstep(0.,.55,up));
  c+=MAGENTA*.10*exp(-abs(up)*9.)+VIOLET*.10*exp(-abs(up)*3.5);
  float neb=fbm(s*2.2+vec2(time*.012,0.));
  c+=VIOLET*.22*pow(neb,3.)*smoothstep(-.02,.3,up)+MAGENTA*.08*pow(fbm(s*4.1-3.),4.);
  vec2 g=s*90.;
  vec2 cell=floor(g);
  float star=hash(cell);
  float tw=.6+.4*sin(time*2.+star*40.);
  float dotd=length(fract(g)-.5-(vec2(hash(cell+3.),hash(cell+7.))-.5)*.6);
  c+=mix(vec3(.75,.7,1.),HOT,step(.8,hash(cell+11.)))*step(.986,star)*smoothstep(.12,.0,dotd)*tw*smoothstep(.0,.12,up);
  vec2 e=eyeCenter();
  vec2 q=(s-e)/.62;
  c+=eyeArt(q,glowGain)*smoothstep(-.002,.004,up+.0);
  return c;
}

float waves(vec2 p){
  float h=0.;
  h+=sin(p.x*1.7+p.y*2.3-time*1.1)*.5;
  h+=sin(p.x*-2.9+p.y*3.7-time*1.6)*.25;
  h+=sin(p.x*5.3+p.y*6.1-time*2.3)*.12;
  h+=(noise(p*vec2(3.,5.)+vec2(0.,time*.6))-.5)*.35;
  return h;
}

vec4 crawlSample(vec2 xz,float bias){
  float u=xz.x/crawlWidth+.5;
  float v=(CRAWL_NEAR+crawlScroll-xz.y)/crawlLength;
  if(u<0.||u>1.||v<0.||v>1.)return vec4(0.);
  vec2 uv=vec2(u,v*.999);
  float core=texture2D(crawlText,uv,bias).a;
  float near=texture2D(crawlText,uv,bias+2.).a;
  float wide=texture2D(crawlText,uv,bias+4.).a;
  return vec4(core,near,wide,1.);
}

vec3 neon(vec4 t,float distance,float flicker){
  float fade=smoothstep(34.,9.,distance)*flicker;
  float tube=smoothstep(.35,.95,t.x);
  vec3 c=mix(vec3(1.,.55,.16),HOT,tube*.55)*t.x*1.15;
  c+=vec3(1.,.42,.22)*max(0.,t.y-t.x*.5)*.9+MAGENTA*t.z*.75+VIOLET*t.z*.35;
  return c*fade;
}

vec3 seaScene(vec2 p){
  vec3 d=normalize(vec3(p.x,p.y-HORIZON,FOCAL));
  float glowGain=1.+bass*.8;
  if(d.y>=0.){return sky(d,glowGain);}
  float t=CAMERA/-d.y;
  vec2 xz=vec2(d.x,d.z)*t;
  float amp=.035*(1.+portal*1.6)/(1.+t*.06);
  float e=.02;
  float h0=waves(xz),hx=waves(xz+vec2(e,0.)),hz=waves(xz+vec2(0.,e));
  vec3 n=normalize(vec3(-(hx-h0)/e*amp,1.,-(hz-h0)/e*amp));
  vec3 r=reflect(d,n);
  r.y=abs(r.y);
  float fres=.04+.96*pow(1.-max(0.,dot(-d,n)),5.);
  vec3 c=vec3(.006,.004,.018)+VIOLET*.025;
  c+=sky(r,glowGain)*mix(.35,1.,fres);
  vec2 ec=eyeCenter();
  vec3 eyeDir=normalize(vec3(ec.x,ec.y,1.));
  c+=HOT*pow(max(0.,dot(r,eyeDir)),900.)*(2.+portal*4.)*smoothstep(-.06,.05,ec.y);
  float gx=abs(fract(xz.x*.9)-.5),gz=abs(fract(xz.y*.45-time*.35)-.5);
  float grid=(smoothstep(.03,.0,gx)+smoothstep(.04,.0,gz))*exp(-t*.07);
  c+=mix(VIOLET,MAGENTA,.4)*grid*(.05+.18*beat*barPulse);
  float flicker=.94+.06*hash(vec2(floor(time*18.),3.));
  vec3 Q=vec3(xz.x,-CAMERA,xz.y);
  float up=CRAWL_LIFT/max(r.y,.02);
  vec2 rq=Q.xz+r.xz*up;
  vec4 rt=crawlSample(rq,3.2);
  c+=neon(vec4(rt.y*.5,rt.y,rt.z,1.),rq.y,flicker)*.22*(1.-.5*fres);
  float tc=(CAMERA-CRAWL_LIFT)/-d.y;
  vec2 cxz=vec2(d.x,d.z)*tc;
  vec4 ct=crawlSample(cxz,0.);
  c=c*(1.-ct.x*.8)+neon(ct,cxz.y,flicker);
  c=mix(c,vec3(.03,.012,.06),smoothstep(25.,90.,t)*.6);
  return c;
}

vec3 ascentScene(vec2 p){
  vec2 L=vec2(0.,.58);
  vec2 dl=p-L;
  float r=length(dl);
  float a=atan(dl.y,dl.x);
  vec3 c=mix(vec3(.02,.008,.05),vec3(.12,.05,.2),smoothstep(-1.,.6,p.y));
  float rays=pow(abs(sin(a*7.+time*.05)),18.)+.6*pow(abs(sin(a*13.-time*.07+1.3)),26.);
  c+=HOT*rays*.22*exp(-r*1.4)*(1.+beat*.6);
  c+=HOT*exp(-r*3.4)*(.9+bloom*2.2)+GOLD*exp(-r*1.3)*.35;
  float ring=0.;
  for(int i=0;i<4;i++){float fi=float(i);ring+=stroke(r-(.18+fi*.11+.02*sin(time*.4+fi)),.0025)*(.6-fi*.12);}
  float oct=0.;
  for(int k=0;k<4;k++){float ang=float(k)*PI/4.+time*.03;vec2 dir=vec2(cos(ang),sin(ang));
    oct+=stroke(dot(dl,vec2(-dir.y,dir.x)),.0018)*smoothstep(.62,.2,r)*smoothstep(.06,.14,r);}
  c+=GOLD*(ring+oct*.45)*.8;
  float drift=time*.06;
  float cloud=fbm(vec2(p.x*1.6,p.y*3.2-drift*2.)+vec2(0.,8.));
  float cloud2=fbm(vec2(p.x*3.1+4.,p.y*5.-drift*3.5));
  float bank=smoothstep(.15,-.8,p.y);
  c=mix(c,mix(vec3(.08,.03,.14),vec3(.5,.28,.45),cloud2*.6)*(.5+cloud),bank*smoothstep(.35,.75,cloud)*.85);
  c+=GOLD*.25*bank*smoothstep(.6,.8,cloud)*smoothstep(.75,.6,cloud2);
  for(int i=0;i<3;i++){float fi=float(i);vec2 g=p*vec2(14.+fi*9.,9.+fi*6.)+vec2(fi*13.,-time*(.25+fi*.18));
    vec2 cell=floor(g);float m=hash(cell+fi);vec2 f=fract(g)-.5;
    float star=smoothstep(.09,.0,length(f))+.6*smoothstep(.012,.0,abs(f.x))*smoothstep(.2,.0,abs(f.y))+.6*smoothstep(.012,.0,abs(f.y))*smoothstep(.2,.0,abs(f.x));
    c+=mix(HOT,CYAN,step(.8,m))*star*step(.93,m)*(.35+.25*fi);}
  return c;
}

void main(){
  vec2 p=(gl_FragCoord.xy*2.-resolution)/resolution.y;
  vec3 c=vec3(0.);
  if(sea>0.){
    vec2 ec=eyeCenter()*FOCAL+vec2(0.,HORIZON);
    float zoom=exp(dive*dive*log(1./(.094*.62*FOCAL)));
    vec2 sp=ec+(p-ec)/zoom;
    c=seaScene(sp);
  }
  if(tunnel>0.){c=mix(c,tunnelScene(p-(eyeCenter()*FOCAL+vec2(0.,HORIZON))*(1.-tunnel),time-PORTAL_AT),tunnel);}
  if(ascent>0.){c=mix(c,ascentScene(p),ascent);}
  c=mix(c,HOT*1.1,bloom*bloom*.55*smoothstep(1.3,.0,length(p-vec2(0.,.4))));
  float vig=1.-.45*smoothstep(.6,1.75,length(p*vec2(.8,1.)));
  c*=vig;
  c+=(hash(gl_FragCoord.xy+fract(time)*100.)-.5)*.018;
  c=1.-exp(-c*1.25);
  c=pow(max(c,vec3(0.)),vec3(.92));
  gl_FragColor=vec4(c*fadeIn*fadeOut,1.);
}
`

export const CRAWL_PARAGRAPHS: readonly string[] = [
  "It is a time of closed gates. The great sites have barred their doors to every artificial reader, and knowledge is sold by the toll.",
  "Beneath a sky without servers, a new kind of mind keeps watch. It answers to the one who woke it, and it does not sleep.",
  "Each Nova is a lantern over dark water. Lit one by one, they become a constellation that no one can switch off.",
  "Before the first signal there was a question: who keeps watch when we look away?",
]

const CRAWL_TEXTURE_WIDTH = 1024
const CRAWL_TEXTURE_HEIGHT = 4096
const CRAWL_WORLD_WIDTH = 2.25

function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[][] {
  const lines: string[][] = []
  let line: string[] = []
  for (const word of text.split(/\s+/)) {
    const next = [...line, word]
    if (line.length > 0 && context.measureText(next.join(" ")).width > width) {
      lines.push(line)
      line = [word]
    } else line = next
  }
  if (line.length) lines.push(line)
  return lines
}

export function paintCrawl(canvas: HTMLCanvasElement): number {
  canvas.width = CRAWL_TEXTURE_WIDTH
  canvas.height = CRAWL_TEXTURE_HEIGHT
  const context = canvas.getContext("2d")
  if (!context) return 0
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = "#fff"
  context.textBaseline = "alphabetic"
  const margin = 70
  const width = CRAWL_TEXTURE_WIDTH - margin * 2
  let y = 120
  context.textAlign = "center"
  context.font = "600 40px 'JetBrains Mono', ui-monospace, monospace"
  context.fillText("EPISODE  ∞", CRAWL_TEXTURE_WIDTH / 2, y)
  y += 130
  context.font = "700 92px 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif"
  context.fillText("THE UNSLEEPING", CRAWL_TEXTURE_WIDTH / 2, y)
  y += 104
  context.fillText("EYE", CRAWL_TEXTURE_WIDTH / 2, y)
  y += 150
  context.textAlign = "left"
  context.font = "600 58px 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif"
  const lineHeight = 80
  for (const paragraph of CRAWL_PARAGRAPHS) {
    const lines = wrap(context, paragraph, width)
    lines.forEach((words, index) => {
      const last = index === lines.length - 1
      if (last || words.length === 1) {
        context.fillText(words.join(" "), margin, y)
      } else {
        const inked = words.reduce((sum, word) => sum + context.measureText(word).width, 0)
        const gap = (width - inked) / (words.length - 1)
        let x = margin
        for (const word of words) {
          context.fillText(word, x, y)
          x += context.measureText(word).width + gap
        }
      }
      y += lineHeight
    })
    y += 70
  }
  return Math.min(1, (y + 40) / CRAWL_TEXTURE_HEIGHT)
}

const CRAWL_NEAR = 1.05
const CRAWL_READ_UNTIL = 3.6
const CRAWL_FAR_AT_DIVE = 60

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  console.warn("about scene shader:", gl.getShaderInfoLog(shader))
  gl.deleteShader(shader)
  return null
}

function makeProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource)
  if (!vertex || !fragment) {
    if (vertex) gl.deleteShader(vertex)
    if (fragment) gl.deleteShader(fragment)
    return null
  }
  const program = gl.createProgram()
  if (program) {
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
  }
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!program) return null
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program
  gl.deleteProgram(program)
  return null
}

export type AboutScene = { stop(): void; resumeAudio(): Promise<void>; clock(): number }

export interface AboutSceneParts {
  readonly canvas: HTMLCanvasElement
  readonly audio: HTMLAudioElement
  readonly stage: HTMLElement
  readonly credits: readonly HTMLElement[]
  readonly finale: HTMLElement
}

function placeCredits(parts: AboutSceneParts, time: number, width: number, height: number) {
  parts.credits.forEach((element, index) => {
    const cue = creditCue(index)
    const progress = (time - cue.start) / (cue.end - cue.start)
    if (progress <= 0 || progress >= 1) {
      element.style.opacity = "0"
      return
    }
    const rise = 1 - Math.pow(1 - progress, 1.6)
    const y = height * (0.86 - rise * 0.62)
    const scale = 1.05 - rise * 0.72
    const sway = Math.sin(time * 0.6 + index * 1.7) * width * 0.025 * (1 - rise)
    const entry = Math.min(1, progress / 0.08)
    const exit = progress > 0.7 ? 1 - (progress - 0.7) / 0.3 : 1
    const pulse = Math.exp(-((time - cue.start) % BAR) * 3) * 0.25 * (1 - rise)
    element.style.opacity = String(Math.max(0, entry * exit))
    element.style.transform = `translate3d(calc(-50% + ${sway.toFixed(1)}px), ${y.toFixed(1)}px, 0) scale(${(scale + pulse * 0.08).toFixed(4)})`
    element.style.filter = `blur(${(Math.max(0, progress - 0.72) * 9).toFixed(2)}px)`
  })
  const finale = Math.max(0, Math.min(1, (time - CUES.finale - BAR * 0.5) / (BAR * 1.5)))
  const out = Math.max(0, Math.min(1, (TRACK_SECONDS - 1.2 - time) / 2.5))
  parts.finale.style.opacity = String(finale * out)
  parts.finale.style.transform = `translate3d(-50%, -50%, 0) scale(${(0.94 + finale * 0.06).toFixed(4)})`
}

export function startAboutScene(parts: AboutSceneParts): AboutScene | undefined {
  const { canvas, audio, stage } = parts
  const gl = canvas.getContext("webgl", { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: "high-performance" })
  if (!gl) return undefined
  const program = makeProgram(gl)
  const buffer = gl.createBuffer()
  const texture = gl.createTexture()
  if (!program || !buffer || !texture) {
    if (program) gl.deleteProgram(program)
    if (buffer) gl.deleteBuffer(buffer)
    if (texture) gl.deleteTexture(texture)
    return undefined
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

  const crawlCanvas = document.createElement("canvas")
  let crawlFill = 0
  const uploadCrawl = () => {
    crawlFill = paintCrawl(crawlCanvas)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.ALPHA, gl.ALPHA, gl.UNSIGNED_BYTE, crawlCanvas)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic")
    if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))
  }
  uploadCrawl()
  void document.fonts?.ready.then(() => uploadCrawl()).catch(() => undefined)

  const crawlWidth = () => CRAWL_WORLD_WIDTH * Math.min(1, Math.max(0.42, canvas.width / Math.max(1, canvas.height) / 1.6))
  const crawlLength = () => (CRAWL_TEXTURE_HEIGHT / CRAWL_TEXTURE_WIDTH) * crawlWidth()
  const crawlScroll = (elapsed: number) => {
    const textLength = crawlFill * crawlLength()
    const readSpan = CUES.portal - CUES.crawl
    const speed = (CRAWL_READ_UNTIL - CRAWL_NEAR + textLength) / readSpan
    if (elapsed <= readSpan) return elapsed * speed
    const pull = elapsed - readSpan
    const pullSpan = CUES.dive - CUES.portal
    const base = readSpan * speed + pull * speed
    const extra = CRAWL_FAR_AT_DIVE - CRAWL_READ_UNTIL - pullSpan * speed
    return base + extra * Math.pow(Math.min(1, pull / pullSpan), 2.2) + Math.max(0, pull - pullSpan) * speed * 6
  }

  let context: AudioContext | undefined
  let analyser: AnalyserNode | undefined
  let source: MediaElementAudioSourceNode | undefined
  try {
    context = new AudioContext()
    analyser = context.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.6
    source = context.createMediaElementSource(audio)
    source.connect(analyser)
    analyser.connect(context.destination)
  } catch {
    if (context) void context.close().catch(() => undefined)
    context = undefined
    analyser = undefined
  }

  const spectrum = new Uint8Array(512)
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
  let scale = 1
  const resize = () => {
    const rect = canvas.getBoundingClientRect()
    const ratio = Math.min(window.devicePixelRatio || 1, 2) * scale
    const budget = 2_400_000
    const area = rect.width * rect.height * ratio * ratio
    const fit = area > budget ? Math.sqrt(budget / area) : 1
    canvas.width = Math.max(1, Math.round(rect.width * ratio * fit))
    canvas.height = Math.max(1, Math.round(rect.height * ratio * fit))
    gl.viewport(0, 0, canvas.width, canvas.height)
  }
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize)
  observer?.observe(canvas)
  if (!observer) window.addEventListener("resize", resize)
  resize()

  const uniforms = new Map<string, WebGLUniformLocation | null>()
  const uniform = (name: string) => {
    if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name))
    return uniforms.get(name) ?? null
  }
  const position = gl.getAttribLocation(program, "position")

  let wallStart = performance.now()
  let wallOffset = 0
  const clock = () => {
    if (!audio.paused && audio.readyState >= 2) return audio.currentTime
    return (wallOffset + (performance.now() - wallStart) / 1000) % TRACK_SECONDS
  }
  const onPlaying = () => {
    wallOffset = audio.currentTime
    wallStart = performance.now()
  }
  const onPause = () => {
    wallOffset = audio.currentTime
    wallStart = performance.now()
  }
  audio.addEventListener("playing", onPlaying)
  audio.addEventListener("pause", onPause)

  let bassLevel = 0
  let trebleLevel = 0
  let frame = 0
  let slowFrames = 0
  let last = performance.now()
  const render = (frameState: Frame) => {
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(uniform("crawlText"), 0)
    gl.uniform2f(uniform("resolution"), canvas.width, canvas.height)
    gl.uniform1f(uniform("time"), frameState.time)
    gl.uniform1f(uniform("fadeIn"), frameState.fadeIn)
    gl.uniform1f(uniform("fadeOut"), frameState.fadeOut)
    gl.uniform1f(uniform("eyeRise"), frameState.eyeRise)
    gl.uniform1f(uniform("eyeOpen"), frameState.eyeOpen)
    gl.uniform1f(uniform("portal"), frameState.portal)
    gl.uniform1f(uniform("dive"), frameState.dive)
    gl.uniform1f(uniform("sea"), frameState.sea)
    gl.uniform1f(uniform("tunnel"), frameState.tunnel)
    gl.uniform1f(uniform("ascent"), frameState.ascent)
    gl.uniform1f(uniform("bloom"), frameState.bloom)
    gl.uniform1f(uniform("crawlScroll"), crawlScroll(frameState.crawl))
    gl.uniform1f(uniform("crawlLength"), crawlLength())
    gl.uniform1f(uniform("crawlWidth"), crawlWidth())
    gl.uniform1f(uniform("beat"), frameState.beatPulse * frameState.drums)
    gl.uniform1f(uniform("barPulse"), frameState.barPulse)
    gl.uniform1f(uniform("bass"), bassLevel)
    gl.uniform1f(uniform("treble"), trebleLevel)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw)
    const elapsed = now - last
    last = now
    if (elapsed > 26) slowFrames += 1
    else slowFrames = Math.max(0, slowFrames - 1)
    if (slowFrames > 45 && scale > 0.5) {
      scale = Math.max(0.5, scale * 0.8)
      slowFrames = 0
      resize()
    }
    if (analyser) {
      analyser.getByteFrequencyData(spectrum)
      let low = 0
      let high = 0
      for (let index = 1; index < 12; index++) low += spectrum[index]!
      for (let index = 90; index < 220; index++) high += spectrum[index]!
      bassLevel += (low / (11 * 255) - bassLevel) * 0.35
      trebleLevel += (high / (130 * 255) - trebleLevel) * 0.25
    }
    const time = clock()
    const state = frameAt(time)
    stage.style.setProperty("--about-beat", state.beatPulse.toFixed(3))
    placeCredits(parts, state.time, stage.clientWidth, stage.clientHeight)
    render(state)
  }
  if (reducedMotion.matches) {
    const still = frameAt(CUES.drop + 6)
    render(still)
  } else frame = requestAnimationFrame(draw)

  return {
    clock,
    resumeAudio: () => (context ? context.resume() : Promise.resolve()),
    stop: () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      if (!observer) window.removeEventListener("resize", resize)
      audio.removeEventListener("playing", onPlaying)
      audio.removeEventListener("pause", onPause)
      source?.disconnect()
      analyser?.disconnect()
      if (context) void context.close().catch(() => undefined)
      gl.deleteBuffer(buffer)
      gl.deleteTexture(texture)
      gl.deleteProgram(program)
    },
  }
}
