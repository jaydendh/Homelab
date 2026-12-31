// red and green: where a reflection looks (across, up), blue: how strongly it shows
vec3 info(vec2 u){
 mat3 q=Q();vec3 ro=vec3(.35,.15,-6.1),rd=normalize(vec3(u,2.35));vec3 o=ro*q,d=rd*q;float t=2.;vec2 h;bool hit=false;
 for(int i=0;i<150;i++){h=map(o+d*t);if(h.x<.0006){hit=true;break;}t+=h.x*.9;if(t>20.)break;}
 if(!hit||h.y==2.||h.y==3.)return vec3(.5,.5,0);
 vec3 p=o+d*t;vec2 e=vec2(.0012,0);vec3 n=normalize(vec3(map(p+e.xyy).x-map(p-e.xyy).x,map(p+e.yxy).x-map(p-e.yxy).x,map(p+e.yyx).x-map(p-e.yyx).x));
 float ao=0.;for(int i=1;i<6;i++){float s=.035*float(i);ao+=(s-map(p+n*s).x)/float(i);}ao=clamp(1.-6.*ao,0.,1.);
 vec3 w=q*reflect(d,n);float fr=.045+.95*pow(1.-max(dot(n,-d),0.),5.);
 return vec3(w.xy*.5+.5,sqrt(clamp((fr+.05)*(h.y==4.?1.8:1.15)*ao,0.,1.)));}
