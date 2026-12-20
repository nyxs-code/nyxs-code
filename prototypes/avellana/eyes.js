import * as T from 'three'

// Local coordinates follow the head, including its original tilt.
export function animateFace(head) {
  const face = head.getObjectByName('Muzzle')
  const parts = [face, head.getObjectByName('MouthCavity'), head.getObjectByName('Tongue')]
  const eyes = { value: new T.Vector3() }
  const expression = { value: new T.Vector3() }
  const feeling = { value: new T.Vector4() }
  face.material = face.material.clone()
  face.material.onBeforeCompile = (shader) => {
    shader.uniforms.eyes = eyes
    shader.uniforms.expression = expression
    shader.uniforms.feeling = feeling
    shader.vertexShader =
      'varying vec3 localPos; uniform vec4 feeling;\n' +
      shader.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nlocalPos=position;')
        // Pull the corners of the closed mouth down, in the tilted axes of the muzzle.
        .replace(
          '#include <morphtarget_vertex>',
          `#include <morphtarget_vertex>
   if(feeling.x>0.&&position.z>120.){
    vec2 lip=mat2(.974,.225,-.225,.974)*vec2(position.x,-position.y)-vec2(34.,112.);
    float a=min(1.,abs(lip.x)/52.);
    float f=feeling.x*(1.-smoothstep(1.,1.7,abs(lip.x)/52.))*(1.-smoothstep(9.,44.,abs(lip.y)));
    transformed.xy+=f*(25.*a*a-6.-11.*sin(3.14159*a))*vec2(.225,-.974);
   }`,
        )
    shader.fragmentShader =
      'varying vec3 localPos; uniform vec3 eyes; uniform vec3 expression; uniform vec4 feeling;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
   #include <map_fragment>
   vec2 p=mat2(.974,.225,-.225,.974)*vec2(localPos.x,-localPos.y);
   float side=sign(p.x);
   vec2 q=(p-vec2(side<0.?-123.:154.,-4.))/vec2(73.,78.);
   float d=length(q);
   if(localPos.z>75. && d<1.52){
    float aa=clamp(fwidth(d),.015,.19);
    float shut=max(eyes.z,side<0.?feeling.z:feeling.w);
    float edge=sqrt(max(0.,1.-q.x*q.x));
    float seam=mix(.24-.24*q.x*q.x,-.20+.33*q.x*q.x,expression.y);
    float upper=mix(-(1.+.075*expression.x)*edge,seam,shut);
    // Worried lids slope down towards the cheeks.
    upper+=(1.-shut)*feeling.x*(.2+.3*q.x*side);
    float lower=mix((.69+.17*expression.x-.14*expression.y)*edge,seam,shut);
    vec3 skin=mix(vec3(.718,.246,.067),vec3(1.,.657,.36),smoothstep(-1.25,.6,q.y));
    skin*=.93+.14*fract(sin(dot(floor(p*.8),vec2(41.3,23.7)))*5375.);
    vec3 color=skin;
    vec2 iris=q-vec2(eyes.x-side*.092,eyes.y+.018);
    float r=length(iris)*(.91+.10*expression.x-.025*expression.z);
    float angle=atan(iris.y,iris.x);
    float fiber=.83+.12*sin(angle*81.+sin(43.*angle))+.10*cos(angle*46.+sin(8.*r));
    vec3 irisColor=mix(vec3(.045,.009,.003),vec3(.58,.188,.037),smoothstep(-.5,.72,iris.y))*fiber;
    irisColor*=1.-.79*smoothstep(.69,.805,r);
    irisColor=mix(vec3(.011,.003,.002),irisColor,smoothstep(.559-aa,.59+aa,r));
    vec3 eye=mix(irisColor,vec3(1.,.87,.76),smoothstep(.80-aa,.8+aa,r));
    eye*=.45+.55*smoothstep(0.,.5,q.y-upper);
    eye+=vec3(.025,.036,.055)*smoothstep(.34,.70,iris.y);
    eye+=vec3(.055,.049,.072)*exp(-15.*pow(abs(iris.y+.42),2.));
    eye+=vec3(1.6)*(1.-smoothstep(.131-aa,.149+aa,length(iris-vec2(-.19-.41*eyes.x,-.32-.42*eyes.y))));
    eye+=vec3(.98)*(1.-smoothstep(.047-aa,.05+aa,length(iris-vec2(.19-.43*eyes.x,-.13-.48*eyes.y))));
    float inside=min(min(q.y-upper,lower-q.y),1.-abs(q.x));
    color=mix(color,eye,smoothstep(-aa,aa,inside)*(1.-smoothstep(.91,1.,shut)));
    float line=abs(q.y-upper)*mix(max(.35,edge),1.,shut);
    color=mix(color,vec3(.031,.006,.002),(1.-smoothstep(.028,.067+aa,line))*(1.-smoothstep(.91,1.03,abs(q.x))));
    float lash=abs(q.y-upper+.11+.025*sin(19.*q.x));
    color=mix(color,vec3(.09,.018,.006),.45*(1.-smoothstep(.0,.068+aa,lash))*smoothstep(.32,.9,q.x*side));
    float mask=1.-smoothstep(1.18,1.47,length(q*vec2(1.,q.y>0.?1.11:1.)));
    diffuseColor.rgb=mix(diffuseColor.rgb,color,mask);
   }
   if(localPos.z>170.){
    vec2 muzzle=p-vec2(30.,108.);
    vec2 pad=vec2(abs(muzzle.x)-155.,muzzle.y+16.)/vec2(75.,40.);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.98,.19,.114),(.1+.19*expression.y+.5*feeling.y)*exp(-dot(pad,pad)));
   }
  `,
      )
  }
  const whiskers = new T.Group()
  head.add(whiskers)
  const fur = new T.LineBasicMaterial({ color: 0xffe4c0, transparent: true, opacity: 0.52, depthWrite: false })
  const strands = []
  for (const side of [-1, 1])
    for (let i = 0; i < 3; i++) {
      const curve = new T.QuadraticBezierCurve3(
        new T.Vector3(46 + side * 73, -76 + side * 12 - i * 12, 255),
        new T.Vector3(57 + side * (219 - i * 7), -29 + side * 42 - i * 28, 259),
        new T.Vector3(55 + side * (322 - i * 17), -54 + side * 61 - i * 47, 214),
      )
      const points = curve.getPoints(12)
      for (let j = 0; j < 12; j++) strands.push(points[j], points[j + 1])
    }
  whiskers.add(new T.LineSegments(new T.BufferGeometry().setFromPoints(strands), fur))
  return (p) => {
    eyes.value.set(
      0.014 + p.glance,
      -0.01 -
        0.13 * p.reach +
        0.15 * p.tap -
        0.17 * p.surprise +
        0.14 * p.rub +
        0.19 * p.typing -
        0.29 * p.pause -
        0.17 * p.found +
        p.lookY,
      p.blinkAmount,
    )
    expression.value.set(Math.max(p.surprise, p.wide), Math.max(p.high, p.happy), p.found)
    feeling.value.set(p.sad, p.blush, p.shutL, p.shutR)
    const opening = T.MathUtils.clamp(p.jaw + 0.55 * p.found, 0, 1)
    const round = opening * Math.min(1, p.surprise + p.round)
    for (const mesh of parts) {
      mesh.morphTargetInfluences[mesh.morphTargetDictionary.JawOpen] = opening - round
      mesh.morphTargetInfluences[mesh.morphTargetDictionary.JawRound] = round
    }
    whiskers.rotation.x = 0.017 * p.breath + 0.055 * p.flick
    whiskers.rotation.z = 0.012 * p.breath
  }
}
