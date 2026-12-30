vec3 scene(vec2 u){
 vec3 ro=vec3(0,0,0),rd=normalize(vec3(u,1.9));vec3 C=vec3(-3.05,.55,4.6);float Rp=1.75;
 vec3 L=normalize(vec3(.50,.085,.86));vec3 N=normalize(vec3(.215,1.,-.135));
 vec3 c=vec3(.0015,.003,.006)+vec3(.0,.012,.022)*exp(-length(u-vec2(-1.1,.9))*1.7);
 c+=vec3(.9)*stars(u,46.)*.5;
 vec3 oc=ro-C;float b=dot(oc,rd),d2=dot(oc,oc)-b*b,tp=1e9;
 if(d2<Rp*Rp){tp=-b-sqrt(Rp*Rp-d2);vec3 p=ro+rd*tp,n=(p-C)/Rp;float lat=dot(n,N);
  float band=.75+.25*fbm(vec2(lat*22.,lat*3.+2.))+.1*sin(lat*60.);float w=dot(n,L);
  float rim=pow(1.-max(dot(n,-rd),0.),3.4);
  vec3 g=mix(vec3(1.,.55,.16),vec3(1.,.86,.55),smoothstep(0.,.5,w));
  c=vec3(.004,.004,.005)+g*band*(smoothstep(-.02,.55,w)*1.5+rim*smoothstep(-.25,.35,w)*1.7)*smoothstep(-1.25,.05,n.y+.55);
  c+=vec3(.004,.02,.03)*pow(1.-max(dot(n,-rd),0.),2.)*smoothstep(-.6,.6,n.y);
 } else {float ed=sqrt(d2)-Rp;vec3 cl=ro-rd*b;vec3 n=normalize(cl-C);c+=vec3(1.,.55,.2)*exp(-ed*30.)*smoothstep(.0,.8,dot(n,L))*.8;}
 float dn=dot(rd,N),t=dot(C-ro,N)/dn;
 if(t>0.&&t<tp){vec3 p=ro+rd*t;float r=length(p-C)/Rp;
  if(r>1.22&&r<4.2){
   float a=.45+.55*n2(vec2(r*26.,1.))*n2(vec2(r*7.,4.))+.35*n2(vec2(r*95.,2.))+.18*n2(vec2(r*330.,3.));
   a*=smoothstep(1.22,1.5,r)*(1.-.9*smoothstep(.02,.0,abs(r-2.72)-.035))*(1.-.7*smoothstep(.012,.0,abs(r-3.42)-.012))*smoothstep(4.2,4.05,r);
   vec3 q=C-p;float s=dot(q,L),m=length(q-L*s);float sh=s>0.?smoothstep(Rp*.985,Rp*1.03,m):1.;
   float fw=pow(max(dot(rd,L),0.),7.);
   vec3 k=mix(vec3(.62,.49,.33),vec3(.95,.86,.70),n2(vec2(r*13.,8.)));
   float graz=clamp(.028/abs(dn),0.,3.);
   vec3 rc=k*a*(.035+.34*pow(fw,1.6)+graz*.30)*sh*smoothstep(26.,5.,t);
   rc+=vec3(1.,.93,.8)*pow(graz,2.4)*.55*sh*a;
   c=mix(c,rc,clamp(a*3.,0.,.995));c+=k*.004;
  }}
 vec2 m=u-vec2(1.12,.12);float ml=length(m);if(ml<.075){float z=sqrt(.075*.075-ml*ml)/.075;vec3 n=vec3(m/.075,-z);c=vec3(.42,.34,.24)*pow(max(dot(n,normalize(vec3(.95,.1,.25))),0.),1.3)*(.6+.6*fbm(m*40.));}
 vec2 s0=vec2(.74,-.56),dir=normalize(vec2(-.32,-1.));vec2 q=u-s0;float al=dot(q,dir),ac=abs(dot(q,vec2(-dir.y,dir.x)));
 c+=vec3(.25,.75,.95)*exp(-ac*150.)*smoothstep(0.,.02,al)*smoothstep(.24,.0,al)*(.35+.9*n2(vec2(al*70.,1.)));
 float l=length(q);c+=vec3(.9,.98,1.)*(.00016/(l*l+.00006));c+=vec3(.4,.7,.9)*exp(-abs(q.y)*260.)*exp(-abs(q.x)*26.)*.4;
 return c;}
