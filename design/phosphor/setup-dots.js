// Draws the orb, the eyes and the flowing dots of setup, one canvas pixel per dot.
// Positions in the picture count from a 1400 wide key art; eyes.webp is its left 1040 by 320 from y 190.
const phSetupDots = `
precision highp float;
uniform vec2 res,orb,mouse,glance,lids;uniform float flow,size,time,gather,energy,eyesIn,squash,heat,clip,seen;
uniform vec4 winA,winB,mapA,mapB,b0;uniform sampler2D art;
float hash(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x*91.7);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}
float b2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
float within(vec2 p,vec4 r){vec2 a=step(r.xy,p)*step(p,r.xy+r.zw);return a.x*a.y;}
vec2 eye(vec2 p,vec2 c,vec2 h,float low,float tilt,float lid){
  float s=sin(tilt),k=cos(tilt);vec2 q=p-c;q=vec2(k*q.x+s*q.y,-s*q.x+k*q.y);
  float bow=1.-pow(abs(q.x/h.x),2.);if(bow<=0.)return p;
  float up=-h.y*bow,dn=low*bow,edge=mix(up,dn,lid),top=up-30.;
  if(q.y<edge&&q.y>top)q.y=mix(top,up+5.*lid,(q.y-top)/(edge-top));
  else if(q.y>=edge)q.x-=glance.x*9.*smoothstep(1.,.35,length(q/vec2(h.x*.8,h.y*1.3)));
  return c+vec2(k*q.x-s*q.y,s*q.x+k*q.y);
}
float face(vec2 p){
  p=eye(p,vec2(385.,372.),vec2(70.,35.),25.,.04,lids.x);
  p=eye(p,vec2(645.,325.),vec2(68.,34.),24.,-.33,lids.y);
  float l=dot(texture2D(art,(p-vec2(0.,190.))/vec2(1040.,320.)).rgb,vec3(.299,.587,.114));
  return smoothstep(.08,1.1,clamp((l-.5)*1.35+.5,0.,1.))*.95;
}
void main(){
  vec2 cell=floor(vec2(gl_FragCoord.x,res.y-gl_FragCoord.y)),p=cell+.5;
  float t=time*.2,grow=mix(.55,1.,gather)*(1.+.035*sin(time*.9));
  // The orb.
  vec2 uv=(p-orb)/size/grow;uv.x/=squash;
  float grain=fbm(cell*.045+vec2(3.1,8.7)+t*.6),r0=length(uv),a=(1.-gather)*2.4*exp(-r0*2.)+.25*sin(time*.22)*exp(-r0*3.);
  vec2 v=mat2(cos(a),-sin(a),sin(a),cos(a))*uv,q=vec2(fbm(v*2.4+t),fbm(v*2.4-t+4.1)),w=v+.3*(q-.5)*(.75+energy);
  float r=length(w),body=smoothstep(.5,.03,r),tex=fbm(w*3.6+q*2.2+t*1.6);
  float f=body*(.45+.72*tex)+(.5+.5*sin(r*40.-time*2.1))*body*(.07+.12*energy);
  float m=length(p-mouse)/size;f+=.2*exp(-m*m*70.)*smoothstep(.72,.2,r0)*step(.06,f);
  f=min(f*clamp((gather*1.75-.3-grain)*3.,0.,1.),.8);
  float lane=hash(vec2(cell.x,7.)),y=cell.y+floor(time*(3.+lane*9.));
  float loose=step(.9965,hash(vec2(cell.x,y)))*smoothstep(.72,.42,r0)*smoothstep(.2,.4,r0)*gather;
  // The main window: it holds the orb, or it shows the eyes.
  float inA=winA.w>1.?within(p,winA):0.,keep=max(inA,step(clip,hash(cell+9.)));
  f*=keep;loose*=keep;
  if(inA>.5&&seen>.01&&hash(cell+3.)<seen*eyesIn+.001){
    f=face(mapA.xy+(p-winA.xy-winA.zw*.5)*mapA.z/winA.z+glance*mapA.z*vec2(.014,.007));loose=0.;}
  else if(inA>.5)f*=1.-seen;
  // Messages stream from the orb to the close-up window.
  if(flow>.01&&inA<.5){
    vec2 to=winB.xy+winB.zw*.5-orb,k=p-orb;float len=length(to),x=dot(k,to)/len/len,y=abs(k.x*to.y-k.y*to.x)/len;
    float band=smoothstep(mix(size*.3,winB.w*.36,x),0.,y)*step(0.,x)*step(x,1.);
    f=max(f,flow*band*(.12+.75*smoothstep(.42,.75,fbm(vec2(x*len*.06-time*1.6,y*.09+3.)))));
  }
  // The close-up window.
  if(winB.w>1.&&within(p,winB)>.5){
    f=face(mapB.xy+(p-winB.xy-winB.zw*.5)*mapB.z/winB.z+glance*vec2(4.,3.));loose=0.;}
  // Dots stream towards the arrow inside the chosen answer.
  if(b0.z>0.&&within(p,b0)>.5){
    vec2 k=(p-b0.xy)/b0.zw;
    float ripple=.1*fbm(vec2(k.x*4.-t*2.,k.y*3.+t))+.05*sin(k.y*7.+time*1.3);
    f=smoothstep(.68-ripple*1.4,1.12,k.x)*(.12+.56*heat)*gather;loose=0.;
  }
  f=clamp(f,0.,1.);
  float th=fract(b2(.125*cell)*.015625+b2(.25*cell)*.0625+b2(.5*cell)*.25+b2(cell));
  float outer=max(step(th+.004,f*1.15),loose),inner=step(th,pow(f,2.2)*1.6-.15);
  vec3 col=mix(mix(vec3(.914,.302,.671),vec3(1.,.47,.74),loose),vec3(.957,.953,.937),inner);
  gl_FragColor=vec4(col*outer,1.);
}
`;
