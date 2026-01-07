var obj1 = {
  a: 1,
  b: 2
};
var obj2 = {
  x: 10,
  y: 20
};
var result = 0;

for (var k1 in obj1) {
    for (var k2 in obj2) {
        result = result + obj1[k1] + obj2[k2];
    }
}

result;
