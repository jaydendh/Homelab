// red: how high the ground is
vec3 info(vec2 u){
 vec3 ro=vec3(0,5.2,-3.4),f=normalize(vec3(0,-1.,.62)),r=vec3(1,0,0),up=cross(f,r);vec3 rd=normalize(f*1.9+u.x*r+u.y*up);
 float t=2.;for(int i=0;i<160;i++){vec3 p=ro+rd*t;float d=p.y-H(p.xz);if(d<.0008*t)break;t+=d*.42;}
 return vec3(clamp((ro+rd*t).y/1.3,0.,1.));}
