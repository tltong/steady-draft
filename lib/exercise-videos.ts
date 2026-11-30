const videoList = [
  ["HIIT",5,"BUWOtP64iQE","HIIT cardio workout","High intensity"],
  ["HIIT",10,"h4OAUnGGWp0","Full-body HIIT with no jumping","Low impact intervals"],
  ["HIIT",20,"tZRc-MmbMEs","Beginner full-body HIIT","Low impact intervals"],
  ["HIIT",30,"0zN_yeZdY1E","Low-impact HIIT workout","Low impact intervals"],
  ["Tai chi walking",5,"AIjRm1Vd9xg","Tai chi walking practice","Gentle"],
  ["Tai chi walking",10,"LITSkTQ1XEg","Tai chi walking workout","Gentle"],
  ["Tai chi walking",20,"x381bV_KGHA","Beginner tai chi walking workout","Gentle"],
  ["Tai chi walking",30,"CXFIRJw_xAo","Tai chi walking workout","Gentle"],
  ["Cardio",5,"AHVLT18Z1XI","Full-body cardio workout","Moderate"],
  ["Cardio",10,"WuQdMF4Ld9s","Full-body cardio with no jumping","Low impact"],
  ["Cardio",20,"DMAxIrCAAZ0","Standing cardio aerobics","Low impact"],
  ["Cardio",30,"vI5MzT-wIjs","Move to the Beat cardio aerobics","Low impact"],
  ["Kickboxing",5,"kaIJpd0_kWQ","Cardio kickboxing workout","Energetic"],
  ["Kickboxing",10,"-BAVU2VXYvY","Kickboxing with Keoni Tamayo","Fast paced"],
  ["Kickboxing",20,"NWcXltUl7E0","Cardio kickboxing with Jess Evans","Energetic"],
  ["Kickboxing",30,"6oLg5fFe5ww","No-equipment cardio kickboxing","Energetic"],
  ["Dance",5,"DS9lFSntGy8","90s dance cardio","Beginner friendly"],
  ["Dance",10,"P6KVlm2RxyE","Charli XCX BRAT dance workout","Energetic"],
  ["Dance",20,"OVys9s4Q4TY","80s dance party workout","Energetic"],
  ["Dance",30,"r7mQ8cGA2fI","Dua Lipa Radical Optimism dance workout","Energetic"],
  ["Zumba",5,"CpsDgAADnp8","Mood Booster Zumba workout","Dance cardio"],
  ["Zumba",10,"U2YX6eZJRos","Introduction to Zumba","Beginner friendly"],
  ["Zumba",20,"7tK5zE5AJHA","Beginner Zumba with Faye and Alec","Beginner friendly"],
  ["Zumba",30,"mZeFvX3ALKY","Beginner Latin dance Zumba workout","Beginner friendly"],
] as const;

export function videosFor(minimumMinutes: number) {
  const choices = new Map<string, { type: string; minutes: number; title: string; intensity: string; url: string }>();
  for (const [type, minutes, id, title, intensity] of videoList) {
    if (minutes < minimumMinutes || (choices.get(type)?.minutes ?? Infinity) <= minutes) continue;
    choices.set(type, { type, minutes, title, intensity, url: `https://www.youtube.com/watch?v=${id}` });
  }
  return [...choices.values()];
}
