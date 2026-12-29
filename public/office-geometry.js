// Dependency-free world geometry and camera mathematics for the cloud office.
export const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
// Shared by the 3D scene and the DOM overlay so projected labels, click
// targets and the fitted camera agree on where each stacked floor sits.
export const TOWER_FLOOR_HEIGHT=3.65;
export function towerFloorBases(floors=[]){
  const ordered=[...floors].filter(Boolean).sort((a,b)=>(a.level??a.index??0)-(b.level??b.index??0));
  return new Map(ordered.map((floor,index)=>[floor.id,index*TOWER_FLOOR_HEIGHT]));
}

export function towerShellBounds(floors) {
  if (floors.length < 2) return null;
  const minX = Math.min(...floors.map(floor => floor.x - floor.width / 2));
  const maxX = Math.max(...floors.map(floor => floor.x + floor.width / 2));
  const minZ = Math.min(...floors.map(floor => floor.z - floor.depth / 2));
  const maxZ = Math.max(...floors.map(floor => floor.z + floor.depth / 2));
  return { minX, maxX, minZ, maxZ, roofY: floors.length * TOWER_FLOOR_HEIGHT };
}
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const dot=(a,b)=>a.reduce((n,v,i)=>n+v*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>{const n=Math.hypot(...a)||1;return a.map(v=>v/n);};
export function multiply(a,b){
 const out=new Float32Array(16);
 for(let col=0;col<4;col++)for(let row=0;row<4;row++)for(let k=0;k<4;k++)out[col*4+row]+=a[k*4+row]*b[col*4+k];
 return out;
}
export function perspective(fov,aspect,near,far){
 const f=1/Math.tan(fov/2),range=1/(near-far);
 return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,(far+near)*range,-1,0,0,2*far*near*range,0]);
}
export function lookAt(eye,target){
 const z=norm(sub(eye,target)),x=norm(cross([0,1,0],z)),y=cross(z,x);
 return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
}
export function cameraMatrix(camera,width,height){
 const {yaw,pitch,distance,target}=camera;
 const eye=[target[0]+distance*Math.cos(pitch)*Math.sin(yaw),target[1]+distance*Math.sin(pitch),target[2]+distance*Math.cos(pitch)*Math.cos(yaw)];
 return multiply(perspective(Math.PI/4,Math.max(1,width)/Math.max(1,height),.1,10000),lookAt(eye,target));
}
export function project(matrix,point,width,height){
 const [x,y,z]=point,w=matrix[3]*x+matrix[7]*y+matrix[11]*z+matrix[15];
 if(w<=0)return null;
 const nx=(matrix[0]*x+matrix[4]*y+matrix[8]*z+matrix[12])/w;
 const ny=(matrix[1]*x+matrix[5]*y+matrix[9]*z+matrix[13])/w;
 const nz=(matrix[2]*x+matrix[6]*y+matrix[10]*z+matrix[14])/w;
 if(Math.abs(nx)>1.15||Math.abs(ny)>1.15||nz>1||nz< -1)return null;
  return {x:(nx+1)*width/2,y:(1-ny)*height/2,depth:nz};
}
// Choose a camera distance that fits every room into the current viewport
// (accounting for the viewport aspect ratio and camera pitch/yaw), instead of
// a fixed extent multiplier that left the office tiny on wide windows.
export function fitCameraDistance(layout,camera,width,height,margin=0.86){
  const points=[];
  const addBox=(x0,x1,z0,z1,y0=0,y1=3)=>{
    for(const x of [x0,x1])for(const y of [y0,y1])for(const z of [z0,z1])points.push([x,y,z]);
  };
  const floors=Array.isArray(layout.floors)?layout.floors:[];
  const stacked=floors.length>1;
  const bases=towerFloorBases(floors);
  const shell=towerShellBounds(floors);
  if(shell){
    // Fit the elevator and canopy wings with the tower, then include the
    // pergola and sign above the roof without shrinking to fit remote trees.
    addBox(shell.minX-3.95,shell.maxX+.30,shell.minZ-.35,shell.maxZ+1.7,-.4,shell.roofY);
    addBox(shell.minX,shell.maxX,shell.minZ,shell.maxZ,shell.roofY,shell.roofY+2.05);
  }
  for(const r of layout.rooms){
    const base=stacked?(bases.get(r.floorId)||0):0;
    addBox(r.x-r.width/2,r.x+r.width/2,r.z-r.depth/2,r.z+r.depth/2,base,base+3.3);
  }
  if(floors.length){
    for(const floor of floors){
      const base=stacked?(bases.get(floor.id)||0):0;
      addBox(floor.x-floor.width/2,floor.x+floor.width/2,floor.z-floor.depth/2,floor.z+floor.depth/2,base,base+(stacked?TOWER_FLOOR_HEIGHT:3));
      for(const sign of [floor.sign]){
        if(!sign)continue;
        for(const x of [sign.x-sign.width/2,sign.x+sign.width/2])
          for(const y of [sign.y-sign.height/2,sign.y+sign.height/2])
            points.push([x,y+base,sign.z]);
      }
    }
  }
  if(Array.isArray(layout.rooms)){
    for(const room of layout.rooms){
      const sign=room.sign;
      if(!sign)continue;
      const base=stacked?(bases.get(room.floorId)||0):0;
      for(const x of [sign.x-sign.width/2,sign.x+sign.width/2])
        for(const y of [sign.y-sign.height/2,sign.y+sign.height/2])
          points.push([x,y+base,sign.z]);
    }
  }
  // The lobby only belongs to the framed view when the layout includes it.
  if(layout.includeLobby!==false)addBox(-9,9,-10,0);
  if(!points.length){addBox(-8,8,-10,0);}
  let distance=Math.max(8,camera.distance||30);
  for(let i=0;i<5;i++){
    const matrix=cameraMatrix({...camera,distance},Math.max(1,width),Math.max(1,height));
    let worst=0,behind=false;
    for(const p of points){
      const w=matrix[3]*p[0]+matrix[7]*p[1]+matrix[11]*p[2]+matrix[15];
      if(w<=0.001){behind=true;break;}
      const nx=Math.abs((matrix[0]*p[0]+matrix[4]*p[1]+matrix[8]*p[2]+matrix[12])/w);
      const ny=Math.abs((matrix[1]*p[0]+matrix[5]*p[1]+matrix[9]*p[2]+matrix[13])/w);
      worst=Math.max(worst,nx,ny);
    }
    if(behind){distance*=1.6;continue;}
    if(worst<=0.0001)break;
    if(Math.abs(worst-margin)<0.015)break;
    // NDC size is approximately inversely proportional to distance for a fitted view.
    distance=clamp(distance*worst/margin,4,4000);
  }
  return distance;
}
export function layoutOffice(snapshot,options={}){
 const includeLobby=options.lobby!==false;
 const departments=[...(snapshot.departments||[])];
 const group=new Map(departments.map(d=>[d.id,[]]));
 for(const employee of snapshot.members||[]) {
   const list=group.get(employee.effectiveDepartmentId);
   if(list)list.push(employee);
 }
 const rooms=[],people=[];
 const columns=Math.max(1,Math.ceil(Math.sqrt(departments.length||1)));
 const perRow=4,columnStep=2.35,rowStep=2.7;
 const maxRows=Math.max(1,...Array.from(group.values(),m=>Math.ceil(m.length/perRow)));
 const roomWidth=11.6,roomDepth=Math.max(9,maxRows*rowStep+3.4),gap=3;
 const lobbyDepth=10,lobbyFront=0,roomTop=lobbyFront+gap;
 departments.forEach((d,i)=>{
   const x=(i%columns-(columns-1)/2)*(roomWidth+gap);
   const z=roomTop+roomDepth/2+Math.floor(i/columns)*(roomDepth+gap);
   rooms.push({id:d.id,name:d.name,x,z,width:roomWidth,depth:roomDepth});
   const staff=group.get(d.id).slice().sort((a,b)=>a.role===b.role?a.name.localeCompare(b.name):a.role==="manager"?-1:1);
   staff.forEach((m,j)=>people.push({...m,roomId:d.id,
     x:x+(j%perRow-(perRow-1)/2)*columnStep,
     z:z-roomDepth/2+2.55+Math.floor(j/perRow)*rowStep}));
 });
 const meeting=snapshot.meetings?.find(m=>m.state==='active'&&m.turns.some(t=>t.jobId));
 if(meeting){
  const participants=[...new Set(meeting.turns.map(t=>t.memberId))];
  const seats=[[-3.3,-5.7],[-1.4,-3.85],[1.4,-3.85],[3.3,-5.7],[1.2,-7.45]];
  for(const person of people){
   const seat=seats[participants.indexOf(person.id)];
   if(!seat)continue;
   [person.avatarX,person.avatarZ]=seat;
   person.meeting=true;
   person.speaking=meeting.turns.some(turn=>turn.memberId===person.id&&turn.state==='running');
  }
 }
 let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
 for(const r of rooms){
   minX=Math.min(minX,r.x-r.width/2);maxX=Math.max(maxX,r.x+r.width/2);
   minZ=Math.min(minZ,r.z-r.depth/2);maxZ=Math.max(maxZ,r.z+r.depth/2);
 }
 if(includeLobby||!rooms.length){
   minX=Math.min(minX,-9);maxX=Math.max(maxX,9);
   minZ=Math.min(minZ,-lobbyDepth);maxZ=Math.max(maxZ,lobbyFront);
 }
 const extent=Math.max(22,maxX-minX,maxZ-minZ);
 return {rooms,people,extent,center:[(minX+maxX)/2,0,(minZ+maxZ)/2],includeLobby};
}
// Pure interpolation: only animate observed layout changes, never invent work.
export function transitionOffice(previous,next,progress){
 const old=new Map(previous.people.map(p=>[p.id,p]));
 const t=clamp(progress,0,1),ease=t*t*(3-2*t);
 return {...next,people:next.people.map(p=>{
  const before=old.get(p.id);if(!before||t>=1)return p;
  const startX=before.avatarX??before.x+.5,startZ=before.avatarZ??before.z+.9;
  const endX=p.avatarX??p.x+.5,endZ=p.avatarZ??p.z+.9;
  if(startX===endX&&startZ===endZ)return p;
  // Desks reflect the current assignment immediately; avatars move toward them.
  const x=startX+(endX-startX)*ease;
  const z=startZ+(endZ-startZ)*ease;
  return {...p,avatarX:x,avatarZ:z,walkX:endX,walkZ:endZ,walking:true};
 })};
}
export function hitPerson(projected,x,y,radius=28){
 return projected.filter(p=>Math.hypot(p.x-x,p.y-y)<=radius).sort((a,b)=>Math.hypot(a.x-x,a.y-y)-Math.hypot(b.x-x,b.y-y)||a.depth-b.depth)[0]??null;
}
const shades={ready:[.18,.72,.55],busy:[.20,.57,.86],running:[.18,.65,.90],leased:[.26,.58,.82],uncertain:[.94,.58,.21],offline:[.43,.48,.55],disabled:[.62,.32,.32]};
export function officeMesh(layout){
 const v=[];
 function box(x,y,z,w,h,d,c){
  const X=x-w/2,Y=y-h/2,Z=z-d/2,U=x+w/2,V=y+h/2,W=z+d/2;
  const points=[[X,Y,Z],[U,Y,Z],[U,V,Z],[X,V,Z],[X,Y,W],[U,Y,W],[U,V,W],[X,V,W]];
  const faces=[[0,1,2,3,.76],[5,4,7,6,.92],[4,0,3,7,.66],[1,5,6,2,.82],[3,2,6,7,1.08],[4,5,1,0,.55]];
  for(const [a,b,e,f,light] of faces)for(const i of [a,b,e,a,e,f])v.push(...points[i],...c.map(q=>Math.min(1,q*light)));
 }
 // central lobby, CEO office, meeting table.
 box(0,-.22,-5,16,.44,10,[.24,.31,.39]);box(0,.9,-7,12,1.8,.25,[.34,.48,.57]);
 box(-4,.7,-5,4,.4,2.0,[.71,.48,.25]);box(3,.8,-5,5,.4,2.7,[.30,.45,.52]);
 box(-4,1.15,-5.45,1.4,.65,.14,[.16,.25,.32]);
 for(const x of [1.4,3,4.6])for(const z of [-7,-3]){box(x,.48,z,.8,.16,.75,[.21,.48,.50]);box(x,.9,z+ (z===-7?-.28:.28),.8,.72,.15,[.21,.48,.50]);}
 box(-7,.65,-5,1.1,1.3,1.1,[.30,.40,.28]);box(-7,1.42,-5,.85,.4,.85,[.23,.63,.32]);
 for(const r of layout.rooms){
  box(r.x,-.22,r.z,r.width,.44,r.depth,[.24,.33,.41]);
  box(r.x,1.1,r.z-r.depth/2,r.width,2.2,.22,[.31,.48,.56]);
  box(r.x-r.width/2, .65,r.z,.22,1.3,r.depth,[.26,.38,.44]);
  box(r.x+r.width/2,.65,r.z,.22,1.3,r.depth,[.26,.38,.44]);
  // Window mullions, department accents and plants.
  for(let k=1.2;k<r.width;k+=2.6){
    box(r.x-r.width/2+k,1.65,r.z-r.depth/2+.13,.12,1.1,.13,[.68,.78,.83]);
    box(r.x-r.width/2+k+1.1,1.9,r.z-r.depth/2+.14,2.0,.10,.16,[.68,.78,.83]);
  }
  for(const dx of [-1,1]){box(r.x+dx*(r.width/2-.75),.35,r.z+r.depth/2-.9,.7,.7,.7,[.52,.39,.29]);box(r.x+dx*(r.width/2-.75),.94,r.z+r.depth/2-.9,.76,.65,.76,[.23,.56,.35]);}
  for(let k=0;k<r.width;k+=2)box(r.x-r.width/2+k,.015,r.z,.025,.02,r.depth,[.35,.42,.49]);
  for(let k=0;k<r.depth;k+=2)box(r.x,.015,r.z-r.depth/2+k,r.width,.02,.025,[.35,.42,.49]);
 }
 for(const e of layout.people){
  box(e.x,.75,e.z,2.45,.24,1.5,[.64,.45,.29]);
  for(const dx of [-1,1])box(e.x+dx,.32,e.z,.15,.64,1.25,[.29,.30,.33]);
  box(e.x-.3,1.3,e.z-.45,1.1,.75,.18,[.14,.20,.26]);box(e.x-.3,1.3,e.z-.31,.92,.55,.03,[.31,.65,.76]);
  box(e.x+.5,.65,e.z+.9,.95,.23,.9,[.16,.22,.30]);
  const x=e.avatarX??e.x+.5,z=e.avatarZ??e.z+.9,shirt=e.role==="manager"?[.85,.65,.29]:(shades[e.status]??shades.offline);
  const status=shades[e.status]??shades.offline;
  box(e.x+.76,1.0,e.z-.44,.22,.22,.22,status);
  box(e.x-.25,.93,e.z+.15,.85,.055,.34,[.19,.25,.32]);
  box(e.x+.5,.95,e.z+1.22,.85,.62,.14,[.16,.22,.30]);
  box(x,.07,z,1.28,.08,1.05,status);
  const rise=e.walking ? .18 : 0;
  box(x,1.25+rise,z,.65,.88,.49,shirt);
  for(const dx of [-.25,.25]){box(x+dx,.56+rise,z,.23,.53,.27,[.20,.25,.30]);box(x+dx,.28+rise,z-.10,.25,.16,.40,[.13,.18,.22]);}
  for(const dx of [-.43,.43]){box(x+dx,1.25+rise,z-.04,.20,.54,.24,shirt);box(x+dx,1.02+rise,z-.22,.20,.18,.39,[.78,.64,.53]);}
  box(x,1.95+rise,z,.54,.49,.50,[.78,.64,.53]);
  box(x,2.22+rise,z,.57,.16,.54,[.24,.20,.18]);
 }
 return new Float32Array(v);
}
