#include "foothold/core.hpp"
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <stdexcept>
using namespace foothold;
void check(bool yes,const char* name){if(!yes){std::cerr<<"FAIL "<<name<<'\n';std::exit(1);}}
bool close(float a,float b){return std::abs(a-b)<1e-6f;}
int main(){
 Joints sdk{};for(int i=0;i<12;i++)sdk[i]=float(i);
 check(to_policy(sdk)==Joints{3,0,9,6,4,1,10,7,5,2,11,8},"SDK to policy ordering");
 check(to_sdk(to_policy(sdk))==sdk,"inverse joint order");
 check(gravity({1,0,0,0})==Vec3{0,0,-1},"upright gravity");
 auto o=observation({1,2,3},{0,0,-1},{.1f,.2f,.3f},default_pose,sdk,sdk);
 check(o[0]==1 && o[5]==-1 && o[8]==.3f && o[9]==0 && o[32]==11 && o[44]==11,"obs45 order and scale");
 Joints a{};a.fill(100);auto q=joint_targets(a);
 check(close(q[0],default_pose[0]+1.6f),"target span after clip");
 check(close(joint_targets(a,false)[0],default_pose[0]+4.25f),"action clip17 scale0.25");
 check(remote_want(Remote{0,0,1,0,0},1.2)==Wanted{1.2,0,0},"fwd max");
 check(close(remote_want(Remote{0,0,.5f,0,0})[0],.375f),"quadratic forward");
 check(shape_command({.05, .6, .15}).mark == Mark::none, "exact gap boundary is zero");
 check(shape_command({1.5f,.8f,1.5f}).command==Vec3{.6f,.5f,.6f},"fast diagonal preserves side");
 check(shape_command({.1f,.4f,0}).command==Vec3{.3f,.4f,0},"diagonal gap raises x");
 check(shape_command({.1f,0,.4f}).command==Vec3{0,0,.4f},"turn gap largest axis");
 Vec3 c{};slew_command(c,{.5f,.5f,.5f});check(c==Vec3{.1f,.15f,.15f},"floor skip at departure (side 0.15)");
 slew_command(c,{});check(c==Vec3{},"floor skip on stop");
 Memory m(MapMode::reconstruction);Depth f{};f.fill(.2f);Obs obs{};obs[0]=1;
 check(m.depth_needed(),"first depth required");
 bool caught=false;try{m.prepare(obs);}catch(const std::invalid_argument&){caught=true;}
 check(caught,"missing first depth rejected");
 auto& in=m.prepare(obs,&f);check(in.first_after_reset && in.depth_tick && in.hist[405]==1 && in.depth2[0]==.2f && in.depth2[3600]==.2f,"initial input buffers");
 std::array<float,128> h{};h.fill(.125f);
 for(int step=1;step<=10;step++){
  m.advance(h,h);obs[0]=float(step+1);f.fill(step==5?.7f:.9f);
  auto& x=m.prepare(obs,step%5==0?&f:nullptr);
  check(x.obs[0]==step+1 && x.hist[45]==step && x.h_prop[0]==.125f,"history and GRU feed back");
  check(x.depth2[0]==(step<10?.2f:.7f),"depth capture delayed one tick");
 }
 m.reset();check(m.step()==0 && m.depth_needed(),"reset all recurrent state");
 Memory off(MapMode::off);check(off.prepare(obs,&f).depth2[0]==0 && !off.depth_needed(),"off depth zero");
 Memory gt(MapMode::gt);HeightMap map{};map.fill(.31f);
 check(gt.prepare(obs,nullptr,&map).use_gt && gt.prepare(obs,nullptr,&map).gt_map[0]==.31f,"GT benchmark input");
 check(close(shape_command({0,.08,0}).command[1],.15f) && shape_command({0,.08,0}).mark==Mark::clip,"side below 0.15 raised");
 // --lateral-min (21:25): the raise and the slew floor follow the runner's value; 0.15 stays the default.
 check(close(shape_command({0,.10,0},1.5,.10).command[1],.10f) && shape_command({0,.10,0},1.5,.10).mark==Mark::none,"side 0.10 kept at lateral 0.10");
 check(close(shape_command({0,.08,0},1.5,.10).command[1],.10f),"side 0.08 raised to lateral 0.10");
 check(close(shape_command({0,-.08,0},1.5,0).command[1],-.08f),"lateral 0 raises nothing");
 {Vec3 d{};slew_command(d,{0,.10f,0},.10);check(close(d[1],.10f),"slew floor follows lateral 0.10");}
 check(close(shape_command({0,-.1,0}).command[1],-.15f),"negative side raised");
 check(shape_command({0,.04,0}).command[1]==0,"side deadband stays zero");
 check(close(shape_command({0,.3,0}).command[1],.3f),"side above minimum unchanged");
 {
  // --mode auto memory: off fills depth, switch carries history, GRU and step; no reset flag.
  Memory a(MapMode::off,true);Obs o{};Depth d{};d.fill(.4f);std::array<float,128> hp{},ht{};
  check(a.depth_needed(),"auto off asks for depth to fill");
  auto& first=a.prepare(o,&d);check(first.map_off && first.first_after_reset && first.depth2[0]==.4f && first.depth2[3600]==.4f,"off fill takes first frame");
  for(int step=1;step<=12;step++){hp.fill(float(step));ht.fill(float(-step));a.advance(hp,ht);o[0]=float(step);d.fill(.5f+step*.01f);
   if(step==7)a.set_mode(MapMode::reconstruction);
   auto& x=a.prepare(o,a.depth_needed()?&d:nullptr);
   check(!x.first_after_reset,"switch never raises first_after_reset");
   check(x.h_prop[0]==float(step) && x.h_terr[0]==float(-step),"GRU states carried across switch");
   check(x.hist[45]==float(step-1),"history carried across switch");
   check(x.map_off==(step<7),"map flag follows mode");
   if(step==10)check(close(x.depth2[0],.55f),"depth queue continues one tick late across switch");}
  check(a.step()==12,"step counter carried");
  Memory b(MapMode::off,true);auto& y=b.prepare(o,nullptr);
  check(y.first_after_reset && y.map_off && y.depth2[0]==0 && b.depth_needed(),"no depth yet: zeros, keeps asking");
 }
 std::cout<<"PASS core contract\n";
}
