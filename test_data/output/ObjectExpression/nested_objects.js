var obj = {
  outer: {
    inner: {
      value: 42
    },
    method() {
      return 100;
    }
  },
  data: {
    x: 10,
    y: 20
  }
};
var result1 = 42;
var result2 = (obj.outer.method(), 100);
var result3 = 10;
var result4 = 20;
42;
100;
10;
20;
