// red and green: where the disc's matter goes in the picture, blue: where the disc is
// (only its upper side: the thin arc below the hole stays as it is)
vec2 disc(vec2 u){
 u-=vec2(.52,.10);float ro_=.32;u=mat2(cos(ro_),sin(ro_),-sin(ro_),cos(ro_))*u;
 vec3 p=vec3(0,1.55,-17.),f=normalize(-p),r=normalize(cross(vec3(0,1,0),f)),up=cross(f,r);vec3 v=normalize(f*1.75+u.x*r+u.y*up);
 vec3 h=cross(p,v);float h2=dot(h,h);
 for(int i=0;i<420;i++){float R2=dot(p,p),rr=sqrt(R2);if(rr<1.||rr>26.)break;
  float dt=clamp(rr*.045,.02,.5);vec3 a=-1.5*h2*p/(R2*R2*rr);vec3 q=p+v*dt+.5*a*dt*dt;v+=a*dt;
  if(p.y*q.y<0.){vec3 k=mix(p,q,p.y/(p.y-q.y));float d=length(k.xz);if(d>2.7&&d<11.&&p.y>0.)return vec2(d,atan(k.z,k.x));if(d>2.7&&d<11.)break;}p=q;}
 return vec2(0);}
vec3 info(vec2 u){
 vec2 c=disc(u);if(c.x==0.)return vec3(.5,.5,0);
 float e=.002;vec2 x=disc(u+vec2(e,0)),y=disc(u+vec2(0,e));if(x.x==0.||y.x==0.||abs(x.x-c.x)>.5||abs(y.x-c.x)>.5)return vec3(.5,.5,0);
 vec2 dx=(x-c)/e,dy=(y-c)/e;dx.y-=step(3.,abs(dx.y*e))*sign(dx.y)*6.28318/e;dy.y-=step(3.,abs(dy.y*e))*sign(dy.y)*6.28318/e;
 vec2 g=vec2(-dy.x,dx.x);float s=dx.y*g.x+dy.y*g.y;vec2 v=abs(s)<1e-4?vec2(0):g/s*pow(3./c.x,1.5);
 float l=length(v);v*=min(l,.5)/max(l,1e-5);
 // in front of the lower arc two layers shine through each other, so the picture itself has to stay there
 vec2 w=u-vec2(.52,.10);if(w.x*.31+w.y*.95<.06)v*=smoothstep(.33,.48,length(w));
 return vec3(v+.5,smoothstep(2.7,3.4,c.x)*smoothstep(11.,8.,c.x));}
