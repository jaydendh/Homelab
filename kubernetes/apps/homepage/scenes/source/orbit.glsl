vec3 scene(vec2 u){
 vec3 rd=normalize(vec3(u,1.7));vec3 C=vec3(1.7,-7.15,7.4);float Rp=6.9;vec3 L=normalize(vec3(-.40,-.205,1.7));
 vec3 c=vec3(.0012,.002,.004)+stars(u,52.)*.6+stars(u+3.,30.)*.35;
 float b=-dot(C,rd),d2=dot(C,C)-b*b;vec3 cl=-rd*b;vec3 nn=normalize(cl-C);
 float sd=max(dot(rd,L),0.);
 if(d2<Rp*Rp){float t=-b-sqrt(Rp*Rp-d2);vec3 p=rd*t,n=(p-C)/Rp;float w=dot(n,L);float mu=max(dot(n,-rd),0.);
  vec3 q=n*7.;float cd=fbm(q.xy*1.8+fbm(q.yz*3.)*1.6+q.z);cd=smoothstep(.42,.78,cd);
  vec3 s=mix(vec3(.004,.011,.022),vec3(.16,.19,.22),cd);
  c=s*(smoothstep(-.10,.35,w)*2.+.05);
  float hz=pow(1.-mu,5.);float az=pow(max(dot(normalize(rd.xy-L.xy*.0+vec2(0,.0)),vec2(0)),0.),1.);
  c+=vec3(.03,.22,.42)*hz*(.12+1.7*pow(sd,26.));c+=vec3(.6,.42,.25)*hz*pow(sd,160.)*1.3;
  float ci=smoothstep(.62,.8,fbm(q.xz*2.4+2.))*smoothstep(.72,.95,n2(q.xz*90.))*(1.-cd)*smoothstep(.0,.4,mu);c+=vec3(1.,.62,.25)*ci*.28;
 } else {float h=(sqrt(d2)-Rp);float a=exp(-h*16.),a2=exp(-h*60.);
  c+=vec3(.05,.28,.62)*a*(.05+1.5*pow(sd,18.));c+=vec3(.9,.62,.38)*a2*pow(sd,70.)*1.5;c+=vec3(.25,.6,.8)*a2*(.06+pow(sd,24.));
  vec2 q=u-L.xy/L.z*1.7;float l=length(q);c+=vec3(1.,.95,.88)*(.0016/(l*l+.0005))*smoothstep(-.01,.03,h);}
 vec2 q=u-L.xy/L.z*1.7;float l=length(q);c+=vec3(1.,.86,.7)*exp(-l*6.)*.22;c+=vec3(.5,.7,1.)*exp(-abs(q.y)*110.)*exp(-abs(q.x)*3.)*.28;
 return c;}
