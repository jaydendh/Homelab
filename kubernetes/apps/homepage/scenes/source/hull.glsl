float rb(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}
mat3 Q(){float a=.62,b=-.30,c=-.17;mat3 y=mat3(cos(a),0,-sin(a),0,1,0,sin(a),0,cos(a)),x=mat3(1,0,0,0,cos(b),sin(b),0,-sin(b),cos(b)),z=mat3(cos(c),sin(c),0,-sin(c),cos(c),0,0,0,1);return x*z*y;}
vec2 map(vec3 p){
 float d=rb(p,vec3(4.6,1.0,1.5),.13);
 d=max(d,-rb(p-vec3(0,.66,-1.5),vec3(4.7,.045,.05),.012));
 for(int i=0;i<4;i++){float y=.30-.27*float(i);d=max(d,-rb(p-vec3(1.35,y,-1.5),vec3(2.35,.055,.12),.05));}
 d=max(d,-rb(p-vec3(-2.6,-.12,-1.5),vec3(.95,.62,.03),.05));
 vec2 r=vec2(d,1.);
 float s=rb(p-vec3(0,.66,-1.452),vec3(4.55,.026,.012),.01);if(s<r.x)r=vec2(s,p.x>-1.35&&p.x<-.05?3.:2.);
 float t=rb(p-vec3(-2.6,-.12,-1.49),vec3(.86,.53,.03),.05);if(t<r.x)r=vec2(t,4.);
 return r;}
float strip(vec3 p,vec3 n,out vec3 col){float s=0.;col=vec3(0);for(int i=0;i<64;i++){float x=-4.5+float(i)*.142;vec3 l=vec3(x,.66,-1.56)-p;float d2=dot(l,l)+.006;float w=max(dot(n,l)/sqrt(d2),0.)/d2;vec3 k=x>-1.35&&x<-.05?vec3(.62,1.,.12):vec3(1.,.95,.88);col+=k*w;}col*=.0045;return s;}
vec3 env(vec3 d){float a=smoothstep(-.1,.9,d.y);vec3 c=mix(vec3(.004),vec3(.045,.05,.058),a);c+=vec3(.42,.45,.5)*smoothstep(.34,.0,abs(d.y-.52-.12*d.x))*.35*smoothstep(-1.,.4,d.x);c+=vec3(.12,.13,.15)*smoothstep(.3,.0,abs(d.y-.14))*.6*smoothstep(.2,-.8,d.z);return c;}
vec3 scene(vec2 u){
 mat3 q=Q();vec3 ro=vec3(.35,.15,-6.1),rd=normalize(vec3(u,2.35));
 vec3 bg=mix(vec3(.028,.029,.031),vec3(.17,.17,.168),smoothstep(-.7,1.5,u.y+.42*u.x))*.34;
 vec3 o=ro*q,d=rd*q;float t=2.;vec2 h;bool hit=false;for(int i=0;i<150;i++){h=map(o+d*t);if(h.x<.0006){hit=true;break;}t+=h.x*.9;if(t>20.)break;}
 float g=0.;vec3 gl=vec3(0);{float bt=1e9,bx=0.;for(int i=0;i<70;i++){float x=-4.5+float(i)*.13;vec3 l=vec3(x,.66,-1.5)-o;float m=length(l-d*dot(l,d));if(m<bt){bt=m;bx=x;}}vec3 k=bx>-1.35&&bx<-.05?vec3(.55,1.,.1):vec3(1.,.93,.84);gl=k*(.030*exp(-bt*9.)+.10*exp(-bt*34.));}
 if(!hit)return bg+gl;
 vec3 p=o+d*t;vec2 e=vec2(.0012,0);vec3 n=normalize(vec3(map(p+e.xyy).x-map(p-e.xyy).x,map(p+e.yxy).x-map(p-e.yxy).x,map(p+e.yyx).x-map(p-e.yyx).x));
 if(h.y==2.)return vec3(2.6,2.45,2.2);if(h.y==3.)return vec3(1.25,2.5,.16);
 n=normalize(n+(vec3(n3(p*260.),n3(p*260.+7.),n3(p*260.+3.))-.5)*.006);
 float ao=0.;for(int i=1;i<6;i++){float s=.035*float(i);ao+=(s-map(p+n*s).x)/float(i);}ao=clamp(1.-6.*ao,0.,1.);
 vec3 rf=reflect(d,n);float fr=.045+.95*pow(1.-max(dot(n,-d),0.),5.);
 vec3 wr=q*rf,wn=q*n;
 float rough=h.y==4.?.35:1.;
 vec3 c=vec3(.011,.0125,.016)*(.4+.9*max(wn.y,0.)+.5*max(dot(wn,normalize(vec3(.7,.5,-.6))),0.))*ao;
 c+=env(wr)*fr*(h.y==4.?1.8:1.15)*ao;c+=env(wr)*.05*ao;
 vec3 sc;strip(p,n,sc);c+=sc*(h.y==4.?.02:.06)*ao;
 return c+gl*.7;}
