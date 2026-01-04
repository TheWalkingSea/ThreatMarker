var key1 = "method1";
var key2 = "method2";
var obj = {
  method1() {
    return 100;
  },

  method2(x) {
    return x * 2;
  }

};
var result1 = (obj.method1(), 100);
var result2 = (obj.method2(25), 50);

100;
50;