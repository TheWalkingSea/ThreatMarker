var obj = {
  a: 1,
  b: 2,
  c: 3
};
obj;
var count = 0;
var lastKey = "";

for (var key in obj) {
    key;
    count++;
    lastKey = key;
}

obj;
count;
lastKey;
