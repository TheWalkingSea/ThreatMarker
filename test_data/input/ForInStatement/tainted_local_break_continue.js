var obj = {
  a: 1,
  b: 2,
  c: 3
};
var count = 0;

for (var key in obj) {
    if (tainted) {
        if (key == "a") {
            continue;
        }
        if (key == "c") {
            break;
        }
    }
    
    count++;
}

count;
