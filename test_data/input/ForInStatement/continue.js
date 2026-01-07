var obj = {
  a: 1,
  b: 2,
  c: 3,
  d: 4
};
var count = 0;

for (var key in obj) {
    if (key == "b") {
        continue;
    }
    key;
    count++;
}

obj;
count;
