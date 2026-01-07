var obj = {
  a: 1,
  b: 2,
  c: 3,
  d: 4,
  e: 5
};
var count = 0;

for (var key in obj) {
    key;
    if (key == "c") {
        break;
    }
    count++;
}

obj;
count;
