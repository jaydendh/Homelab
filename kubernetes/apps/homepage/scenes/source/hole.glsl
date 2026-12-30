vec3 scene(vec2 u){
 u-=vec2(.52,.10);float ro_=.32;u=mat2(cos(ro_),sin(ro_),-sin(ro_),cos(ro_))*u;
 vec3 p=vec3(0,1.55,-17.),f=normalize(-p),r=normalize(cross(vec3(0,1,0),f)),up=cross(f,r);vec3 v=normalize(f*1.75+u.x*r+u.y*up);
 vec3 h=cross(p,v);float h2=dot(h,h);vec3 c=vec3(0);float tr=1.;float gl=0.;bool fell=false;
 for(int i=0;i<420;i++){float R2=dot(p,p),rr=sqrt(R2);if(rr<1.){fell=true;break;}if(rr>26.)break;
  float dt=clamp(rr*.045,.02,.5);vec3 a=-1.5*h2*p/(R2*R2*rr);vec3 q=p+v*dt+.5*a*dt*dt;v+=a*dt;
  if(p.y*q.y<0.){vec3 k=mix(p,q,p.y/(p.y-q.y));float d=length(k.xz);if(d>2.7&&d<11.){
    float an=atan(k.z,k.x)+9./sqrt(d)*1.4;float s=fbm(vec2(d*4.2,an*1.6))*.65+.5*n2(vec2(d*15.,an*2.2));s=pow(s,1.7)*1.7;
    float den=smoothstep(2.7,3.3,d)*smoothstep(11.,4.,d);float te=pow(3./d,1.35);
    vec3 dir=normalize(vec3(-k.z,0,k.x));float dop=pow(1./(1.-.52*dot(dir,normalize(v))*inversesqrt(d/3.)),3.);
    vec3 col=mix(vec3(1.,.34,.09),vec3(1.,.86,.66),clamp(te*1.05,0.,1.));
    c+=tr*col*s*den*te*dop*1.5;tr*=1.-.75*den*clamp(s,0.,1.);}}
  gl+=dt*exp(-abs(q.y)*5.)*smoothstep(12.,3.,rr)*.006;p=q;}
 if(!fell){vec3 d=normalize(v);c+=tr*vec3(.8,.88,1.)*(stars(d.xy/(abs(d.z)+.35),90.)*.8+stars(d.xy/(abs(d.z)+.35)+4.,60.)*.35);}
 return c*.9+vec3(1.,.5,.22)*gl;}
