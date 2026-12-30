precision highp float;uniform vec2 R,O;uniform float S;
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float h3(vec3 p){p=fract(p*.1031);p+=dot(p,p.zyx+31.32);return fract((p.x+p.y)*p.z);}
float n2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+1.),f.x),f.y);}
float n3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1)),f.x),f.y),f.z);}
const mat2 M=mat2(.8,.6,-.6,.8);
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<6;i++){s+=a*n2(p);p=M*p*2.03;a*=.5;}return s;}
float ridge(vec2 p){float a=.5,s=0.,w=1.;for(int i=0;i<9;i++){float n=1.-abs(2.*n2(p)-1.);n*=n;s+=a*n*w;w=clamp(n*1.6,0.,1.);p=M*p*2.07;a*=.48;}return s;}
float stars(vec2 u,float d){vec2 g=u*d,i=floor(g);float r=h1(i);vec2 c=vec2(h1(i+7.),h1(i+19.))*.6+.2;return smoothstep(.09,.0,length(fract(g)-c))*step(.965,r)*(.25+.75*h1(i+3.));}
vec3 tone(vec3 c){c=max(c,0.);c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);return pow(clamp(c,0.,1.),vec3(1./2.2));}
vec3 scene(vec2 u);
void main(){vec3 c=vec3(0);for(float a=0.;a<S;a++)for(float b=0.;b<S;b++){vec2 f=gl_FragCoord.xy+O+(vec2(a,b)+.5)/S-.5;c+=tone(scene((2.*f-R)/R.y));}gl_FragColor=vec4(c/(S*S)+(h1(gl_FragCoord.xy+O)-.5)/255.,1);}
