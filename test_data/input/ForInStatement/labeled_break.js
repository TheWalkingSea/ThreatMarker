var obj1 = {
  a: 1,
  b: 2,
  c: 3
};
var obj2 = {
  x: 10,
  y: 20,
  z: 30
};
var result = 0;

outer: for (var k1 in obj1) {
    for (var k2 in obj2) {
        if (k1 == "b" && k2 == "y") {
            break outer;
        }
        result++;
    }
}

result;
