// red: how near, green: water, blue: sky
vec3 info(vec2 u){
 vec3 ro=vec3(37.,2.6,41.),rd=normalize(vec3(u.x,u.y+.06,1.75));
 float t=.6;bool hit=false,rock=false;for(int i=0;i<420;i++){vec3 p=ro+rd*t;float z=SP(p);float d=p.y-H(p.xz,0);if(min(d,z)<.0015*t){hit=true;rock=z<d;break;}t+=min(max(d*.32,.004*t),max(z,.0015*t));if(t>75.)break;}
 if(!hit)return vec3(0,0,1);
 return vec3(sqrt(clamp(2.5/t,0.,1.)),rock?0.:smoothstep(-1.2,-1.31,(ro+rd*t).y),0);}
