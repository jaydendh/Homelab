vec2 sun=vec2(.62,.62);
float H(vec2 p,int hi){
 float d=p.y;float h=-1.1+1.5*ridge(p*.16+3.1)*smoothstep(1.,14.,d)*(.4+.03*d)+.35*fbm(p*.5);
 h+=5.*smoothstep(16.,42.,d)*pow(fbm(p*.07+vec2(5.3,1.)),2.);
 float v=abs(p.x-1.6-1.6*sin(d*.32)-.12*d);h-=1.*smoothstep(3.2,.2,v)*smoothstep(30.,6.,d);
 if(hi>0)h+=.16*ridge(p*1.3)+.05*ridge(p*4.1);
 return max(h,-1.32+.012*n2(p*9.));}
float f3(vec3 p){return .5*n3(p)+.25*n3(p*2.1+3.)+.125*n3(p*4.3+7.)+.07*n3(p*9.1)+.035*n3(p*19.);}
float sp(vec3 p,vec3 c,float ht,float r){vec3 q=p-c;float y=clamp(q.y/ht,0.,1.);q.x+=.5*sin(y*3.+c.x)*r*.5;float pr=r*(.62+.62*smoothstep(.15,.62,y)*smoothstep(1.12,.7,y)+.5*smoothstep(.2,.0,y));float d=max(length(q.xz*vec2(1.,.85))-pr,q.y-ht);return (d+(f3(p*vec3(1.1,.8,1.1))-.5)*1.9*min(r,1.3)+.12)*.55;}
float SP(vec3 p){float d=min(sp(p,vec3(-5.6,-1.6,17.),7.9,1.35),sp(p,vec3(8.4,-1.6,25.),6.9,1.15));return min(d,sp(p,vec3(1.5,-1.,40.),4.6,.6));}
vec3 sky(vec2 u){
 vec3 c=mix(vec3(.10,.36,.72),vec3(.006,.03,.12),smoothstep(-.15,.75,u.y));
 float st=fbm(vec2(u.x*.9+u.y*.6,u.y*9.-u.x*.8));c+=vec3(.05,.15,.27)*smoothstep(.42,.8,st)*smoothstep(.62,.0,abs(u.y-.12));
 vec2 q=u-sun;float r=length(q);
 c+=vec3(.12,.30,.62)*exp(-r*2.6)*.9;
 float R0=.125;float cor=exp(-max(r-R0,0.)*22.)*smoothstep(R0-.006,R0+.004,r);
 float an=atan(q.y,q.x);c+=vec3(1.,.97,.9)*cor*(1.1+.5*n2(vec2(an*5.,2.)));
 vec2 dm=q-vec2(-.107,-.055);float dl=length(dm);c+=vec3(1.,.98,.94)*(.0042/(dl*dl+.0006))*.55;
 c+=vec3(.5,.7,1.)*exp(-abs(dot(dm,normalize(vec2(-.38,.92))))*160.)*exp(-dl*3.2)*.55;
 if(r<R0)c=mix(c,vec3(.012,.03,.08)+vec3(1.)*(.0042/(dl*dl+.0006))*.25,smoothstep(R0,R0-.004,r));
 return c;}
vec3 scene(vec2 u){
 vec3 ro=vec3(0,1.5,0),rd=normalize(vec3(u.x,u.y+.06,1.75));
 vec3 L=normalize(vec3(sun.x,sun.y+.06,1.75));
 float t=.6;bool hit=false,rock=false;for(int i=0;i<420;i++){vec3 p=ro+rd*t;float z=SP(p);float d=p.y-H(p.xz,0);if(min(d,z)<.0015*t){hit=true;rock=z<d;break;}t+=min(max(d*.32,.004*t),max(z,.0015*t));if(t>75.)break;}
 vec3 s=sky(u);if(!hit)return s*.42;
 vec3 p=ro+rd*t;float e=.0018*t+.004;vec3 n=normalize(vec3(H(p.xz-vec2(e,0),1)-H(p.xz+vec2(e,0),1),2.*e,H(p.xz-vec2(0,e),1)-H(p.xz+vec2(0,e),1)));
 if(rock){vec2 E=vec2(.02,0);n=normalize(vec3(SP(p+E.xyy)-SP(p-E.xyy),SP(p+E.yxy)-SP(p-E.yxy),SP(p+E.yyx)-SP(p-E.yyx)));}
 float sh=1.,q=.15;for(int i=0;i<50;i++){vec3 k=p+L*q;float d=min(k.y-H(k.xz,0),SP(k)*1.4);sh=min(sh,9.*d/q);q+=clamp(d*.5,.08,1.2);if(sh<.01||q>26.)break;}sh=clamp(sh,0.,1.);
 float wet=rock?0.:smoothstep(-1.2,-1.31,p.y);
 vec3 alb=mix(vec3(.05,.07,.1),vec3(.13,.17,.23),fbm(p.xz*1.4));
 vec3 c=alb*(max(dot(n,L),0.)*sh*vec3(.62,.86,1.25)+vec3(.02,.06,.15)*(.45+.55*n.y));
 vec3 hv=normalize(L-rd);c+=vec3(.7,.86,1.)*pow(max(dot(n,hv),0.),mix(26.,120.,wet))*sh*mix(.10,1.7,wet);
 float fr=pow(1.-max(dot(n,-rd),0.),4.);c+=vec3(.03,.09,.2)*fr*(.35+wet);
 float fog=1.-exp(-pow(t*.021,1.7));c=mix(c,vec3(.022,.085,.19),fog*.8);
 return c;}
