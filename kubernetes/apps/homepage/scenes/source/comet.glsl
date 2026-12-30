float H(vec2 p){vec2 q=p;q=mat2(.86,.5,-.5,.86)*q;q.x*=.55;vec2 w=vec2(fbm(q*.8),fbm(q*.8+4.))*1.2;float r=ridge(q*.55+w);return .62*r+.35*fbm(q*1.1+w)+.1*ridge(q*2.6+w)+.028*fbm(q*17.)+.012*fbm(p*46.);}
vec3 scene(vec2 u){
 vec3 ro=vec3(0,5.2,-3.4),f=normalize(vec3(0,-1.,.62)),r=vec3(1,0,0),up=cross(f,r);vec3 rd=normalize(f*1.9+u.x*r+u.y*up);
 float t=2.;for(int i=0;i<160;i++){vec3 p=ro+rd*t;float d=p.y-H(p.xz);if(d<.0008*t)break;t+=d*.42;}
 vec3 p=ro+rd*t;float e=.005;vec3 n=normalize(vec3(H(p.xz-vec2(e,0))-H(p.xz+vec2(e,0)),2.*e,H(p.xz-vec2(0,e))-H(p.xz+vec2(0,e))));
 vec2 hd=vec2(-.62,.60);vec3 rh=normalize(f*1.9+hd.x*r+hd.y*up);vec3 Lp=ro+rh*((ro.y-1.55)/-rh.y);
 vec3 L=Lp-p;float d=length(L);L/=d;
 float sh=1.,q=.05;for(int i=0;i<60;i++){vec3 k=p+L*q;float g=k.y-H(k.xz);sh=min(sh,7.*g/q);q+=clamp(g*.5,.02,.3);if(sh<.01||q>d)break;}sh=clamp(sh,0.,1.);
 vec3 alb=vec3(.20,.215,.235)*(.55+.7*fbm(p.xz*3.));
 vec3 c=alb*max(dot(n,L),0.)*(.12+.88*sh)*5.2/(1.+d*d*1.15);
 vec3 sl=normalize(vec3(-.75,.42,.55));c+=alb*vec3(.10,.13,.17)*max(dot(n,sl),0.)*1.;c+=alb*vec3(.016,.02,.026);
 vec3 hv=normalize(L-rd);c+=vec3(.9,.95,1.)*pow(max(dot(n,hv),0.),30.)*sh*.6/(1.+d*d*1.3);
 c*=smoothstep(2.5,.4,length(u-vec2(-.5,.2)))*.8+.2;
 vec2 dir=normalize(vec2(-.62,.78));vec2 g=u-hd;float al=dot(g,dir),ac=abs(dot(g,vec2(-dir.y,dir.x)));
 float wd=mix(.0045,.017,clamp(al/.55,0.,1.));
 c+=mix(vec3(1.,.98,.95),vec3(.45,.55,.62),clamp(al/.5,0.,1.))*exp(-pow(ac/wd,2.))*smoothstep(-.004,.01,al)*exp(-al*3.6)*2.6;
 c+=vec3(.75,.85,1.)*exp(-ac*22.)*smoothstep(-.02,.03,al)*exp(-al*3.)*.16;
 float l=length(g);c+=vec3(1.)*(.0007/(l*l+.00035));c+=vec3(.6,.7,.8)*exp(-l*5.)*.12;
 for(float k=0.;k<3.;k++){vec2 v=u*(24.+17.*k)+k*9.;vec2 i=floor(v);float z=h1(i+k);vec2 o=vec2(h1(i+1.7),h1(i+5.1))*.7+.15;float near=exp(-ac*(3.5+k))*exp(-max(al,0.)*1.2)*exp(-max(-al,0.)*2.6);c+=vec3(.85,.92,1.)*smoothstep(.10,.02,length(fract(v)-o))*step(1.-.32*near,z)*(.25+.8*near);}
 return c;}
